Sh.M LiveDub AI - Complete package
==================================
Creator: Shayan Monavari - https://shayanmonavari.ir/

This zip holds every project we built, each one in its own zip.
Start with TUTORIAL-FA.md: a complete Persian step-by-step guide
(installation, API key, local engine, Android, video dubbing, fixing).

Contents:

  android/shm-livdub-android-1.0.0.zip
      Android app project (Java source, build script, host tests) and,
      inside it under apk/, the signed installable file
      shm-livdub-android-1.0.0.apk (Android 10 or newer).

  android/shm-livdub-android-studio-1.0.0.zip
      The same Android app as an Android Studio project (Gradle wrapper
      included). Unzip it, then in Android Studio: File -> Open -> choose
      the unzipped folder -> wait for Gradle Sync -> press Run. The built
      APK is inside it too, under apk/.

  extension/shm-livdub-ai-1.1.6.zip
      Chrome extension (Manifest V3). Unzip it and load the folder in
      Chrome with "Load unpacked" on chrome://extensions.

  runtime/shm-livdub-local-runtime-1.4.0.zip
      Local engine (Node.js). Works on Windows, macOS and Linux.
      Run runtime/start-windows.cmd on Windows or runtime/start-linux.sh
      on Linux/macOS. Needs Node.js 22 or newer on the computer.

  linux/shm-livdub-local-runtime_1.4.0_amd64.deb
      Easiest install for Linux (Ubuntu, Debian, Mint and other Debian
      family systems). Open this file with the software center (or
      double-click it) and press Install. No terminal is needed.
      After install, open "Sh.M LiveDub - Local Engine" from the
      applications menu. Node.js is inside the package.

  linux/shm-livdub-local-runtime-1.4.0-linux-x64.zip
      Linux package of the local engine (x64) with its own copy of
      Node.js inside, for computers without root access:
          unzip shm-livdub-local-runtime-1.4.0-linux-x64.zip
          cd shm-livdub-local-runtime-1.4.0-linux-x64
          ./install.sh            (or ./install.sh --autostart)
      Then open "Sh.M LiveDub - Local Engine" from the applications menu.
      If the execute bit is lost: bash install.sh
      and chmod +x node/bin/node.
      On Linux the local engine is the same; live dubbing in the browser
      uses the Chrome extension above.

  windows/shm-livdub-windows-installer.zip
      Scripts that build the Windows setup (Inno Setup 6) on Windows:
      installer/windows/build-setup.bat. The finished ShM-LiveDub-Setup
      .exe is not built here; it must be built on Windows.

  docs/shm-livdub-docs-1.1.6.zip
      All guides in Persian: installation, Gemini API key, local engine,
      video dubbing, desktop apps, Android, test report.

  source/shm-livdub-source-1.1.6.zip
      The full source tree (all projects, tests, docs, license), ready to
      upload to GitHub. No build output and no signing key inside.

Quick start:
  - Phone: unzip android/shm-livdub-android-studio-1.0.0.zip and open it in
    Android Studio, or unzip android/shm-livdub-android-1.0.0.zip and
    install apk/shm-livdub-android-1.0.0.apk directly.
    Enter a Gemini API key in the app, or on your computer run
      livdub-runtime serve --lan
    and enter the Wi-Fi address and pairing code shown there in the app.
  - Computer (Chrome): load the extension zip, install the local engine
    (Windows setup or Linux .deb package), then use "Local engine" in
    the extension panel.
  - Video dubbing: use the local engine control panel at
    http://127.0.0.1:8747/ui

What was tested and what was not is written in docs/android-fa.md and
docs/desktop-apps-fa.md inside docs/.
