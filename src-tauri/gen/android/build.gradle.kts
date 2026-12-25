buildscript {
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        classpath("com.android.tools.build:gradle:9.2.1")
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.10")
    }
}

allprojects {
    repositories {
        google()
        mavenCentral()
    }
}

// tauri-android 的源码在 Cargo 缓存里，产物不写回那里。
subprojects {
    layout.buildDirectory = rootProject.layout.projectDirectory.dir("build/$name")
}
