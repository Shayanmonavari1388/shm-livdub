Sh.M LiveDub AI - Android Studio project
========================================
Creator: Shayan Monavari - https://shayanmonavari.ir/

How to open and run:
  1. Unzip this file. Keep the folder "ShMLiveDub" (or whatever you name it).
  2. Android Studio -> File -> Open -> choose this folder (the one that has
     settings.gradle and build.gradle).
  3. Wait for Gradle Sync to finish. Android Studio downloads Gradle 8.7 and
     the Android Gradle Plugin 8.5.2 automatically (internet needed once).
  4. Connect an Android 10+ phone with USB debugging on, or start an emulator
     with Android 10 (API 29) or newer in the Device Manager.
  5. Press the green Run button. The app "Sh.M LiveDub" installs and opens.

Requirements:
  - Android Studio Koala (2024.1) or newer.
  - JDK 17 (the one bundled with Android Studio works).
  - Android SDK Platform 34 and Build-Tools 34.0.0 (Android Studio installs
    them when it asks).
  - The app uses only the Android framework. There are no libraries to add.

Project layout:
  app/src/main/java/com/shm/livdub/   Java source of the app
  app/src/main/AndroidManifest.xml    permissions, activity and service
  app/src/main/res/                   strings, styles, icon
  apk/shm-livdub-android-1.0.0.apk    already built and signed APK for a
                                      quick install without Android Studio

What the app does:
  - Live dubbing with your own Gemini API key (entered in the app; the key
    is stored only on the phone).
  - Live dubbing and video dubbing with the models installed on your computer
    through Wi-Fi. On the computer run: livdub-runtime serve --lan
    and enter the Wi-Fi address and the 6 digit pairing code in the app.
  - The app is in Persian (right to left).

Guides (in Persian) are in the complete package under docs/:
  docs/android-fa.md              install, use, limits, tested/not tested
  docs/android-test-guide-fa.md   step-by-step test on a real phone

Notes:
  - The debug build uses the automatic Android Studio debug key.
  - For a release APK or AAB: Build -> Generate Signed Bundle / APK.
  - minSdk 29 (Android 10), targetSdk 34, package com.shm.livdub.
