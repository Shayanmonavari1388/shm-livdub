Sh.M LiveDub Local Engine - Linux package
==========================================

This package contains the local engine and its own copy of Node.js.
Nothing else is needed.

Install for the current user:

    ./install.sh

Add --autostart to also start the engine when you log in:

    ./install.sh --autostart

After install, open "Sh.M LiveDub - Local Engine" from the applications
menu. The control panel opens in its own window. The first start downloads
the speech, translation and voice models that fit this computer.

From a terminal:

    ~/.local/bin/livdub-runtime serve --open
    ~/.local/bin/livdub-runtime detect
    ~/.local/bin/livdub-runtime models

Remove the app (models in ~/.shm-livdub stay):

    ~/.local/share/shm-livdub/uninstall.sh

Creator: Shayan Monavari - https://shayanmonavari.ir/
