import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    check(propFile.isFile) { "缺少 app/tauri.properties，请先运行 npm run build:android。" }
    propFile.inputStream().use { load(it) }
}

val updateTest = providers.gradleProperty("updateTest").orNull == "true"
// 给人手测的包：包名和名称不同，能和正式版装在一起，资料互不影响。
val preview = providers.gradleProperty("preview").orNull == "true"
val signingFile = rootProject.file(if (updateTest) "update-test-keystore.properties" else "keystore.properties")
val hasReleaseKey = signingFile.exists()

android {
    compileSdk = 37
    namespace = "com.bili.music"
    defaultConfig {
        applicationId = "io.github.jmiao11.music" + if (updateTest) ".updatetest" else if (preview) ".preview" else ""
        // 28 起系统才支持 appComponentFactory，旧 WebView 的提示页靠它。
        minSdk = 28
        targetSdk = 36
        versionCode = checkNotNull(tauriProperties.getProperty("tauri.android.versionCode")).toInt()
        versionName = checkNotNull(tauriProperties.getProperty("tauri.android.versionName")).also { check(it.isNotBlank()) }
    }
    if (updateTest || preview) {
        val names = if (updateTest) "src/updateTest/res" else "src/preview/res"
        for (variant in listOf("debug", "release")) sourceSets.getByName(variant).res.srcDir(names)
    }
    if (hasReleaseKey) {
        val props = Properties().apply { signingFile.reader().use { load(it) } }
        fun externalFile(name: String): File {
            val path = checkNotNull(props.getProperty(name)?.takeIf { it.isNotBlank() }) {
                "keystore.properties 缺少 $name"
            }
            val target = File(path)
            val repo = rootProject.file("../../..").toPath().toRealPath()
            check(target.isAbsolute && target.isFile && !target.toPath().toRealPath().startsWith(repo)) {
                "$name 须指向仓库外的文件，请填写绝对路径"
            }
            return target
        }
        signingConfigs.create("release") {
            storeFile = externalFile("storeFile")
            storeType = "PKCS12"
            keyAlias = "bili-music"
            val password = externalFile("passwordFile").readText().trimEnd('\r', '\n')
            check(password.isNotEmpty()) { "签名密码文件为空" }
            storePassword = password
            keyPassword = password
        }
    }
    buildTypes {
        getByName("debug") {
            isJniDebuggable = true
        }
        getByName("release") {
            signingConfig = signingConfigs.getByName(if (hasReleaseKey) "release" else "debug")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                *fileTree(".") { include("**/*.pro") }
                    .plus(getDefaultProguardFile("proguard-android-optimize.txt"))
                    .toList().toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        buildConfig = true
    }
    // AGP 9.2.1 的 Lint 分析 .kts 构建脚本时自己会崩溃，正式包先不跑。
    lint.checkReleaseBuilds = false
}

androidComponents.onVariants(androidComponents.selector().withBuildType("release")) { variant ->
    val arch = if (file("src/main/jniLibs/arm64-v8a").isDirectory) "arm64" else "x64"
    val suffix = if (hasReleaseKey) "" else "-TEST-SIGNED"
    if (!hasReleaseKey) logger.warn("警告：未配置正式密钥，APK 使用测试签名，请勿发布！")
    variant.outputs.single().apply {
        outputFileName.set("Bili-Music-v${versionName.get()}-android-$arch$suffix.apk")
    }
}

kotlin {
    compilerOptions.jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
}

dependencies {
    implementation("androidx.media3:media3-exoplayer:1.11.2")
    implementation("androidx.media3:media3-session:1.11.2")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
}

apply(from = "tauri.build.gradle.kts")
