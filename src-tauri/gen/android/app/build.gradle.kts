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

android {
    compileSdk = 37
    namespace = "com.bili.music"
    defaultConfig {
        applicationId = "com.bili.music"
        // 28 起系统才支持 appComponentFactory，旧 WebView 的提示页靠它。
        minSdk = 28
        targetSdk = 36
        versionCode = checkNotNull(tauriProperties.getProperty("tauri.android.versionCode")).toInt()
        versionName = checkNotNull(tauriProperties.getProperty("tauri.android.versionName")).also { check(it.isNotBlank()) }
    }
    buildTypes {
        getByName("debug") {
            isJniDebuggable = true
        }
        getByName("release") {
            // 只用于本机测试；正式签名等发版时再定。
            signingConfig = signingConfigs.getByName("debug")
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
