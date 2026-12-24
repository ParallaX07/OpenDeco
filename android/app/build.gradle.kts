plugins {
    id("com.android.application")
}

val keystore = System.getenv("ANDROID_KEYSTORE_FILE")?.takeIf { it.isNotBlank() }

android {
    namespace = "io.github.parallax07.decopanel"
    // Kept in step with targetSdk below.
    //noinspection GradleDependency
    compileSdk = 36
    // Java only: keeps the Kotlin standard library out of the APK.
    enableKotlin = false

    defaultConfig {
        applicationId = "io.github.parallax07.decopanel"
        minSdk = 29
        // ceiling: at 37, reaching the LAN needs the ACCESS_LOCAL_NETWORK runtime permission.
        // Raise this only together with that permission request.
        //noinspection OldTargetApi
        targetSdk = 36
        versionName = System.getenv("VERSION_NAME")?.takeIf { it.isNotBlank() } ?: "0.0.0-dev"
        versionCode = System.getenv("VERSION_CODE")?.takeIf { it.isNotBlank() }?.toInt() ?: 1
    }

    signingConfigs {
        if (keystore != null) {
            create("release") {
                storeFile = file(keystore)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = "deco-panel"
                keyPassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // Null without a keystore: the APK is then left unsigned.
            signingConfig = signingConfigs.findByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
}
