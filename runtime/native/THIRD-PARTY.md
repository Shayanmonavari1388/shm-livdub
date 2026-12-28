# Third-party speech engine: Telegram TinyASR

Sh.M LiveDub's light local speech option uses **TinyASR**, the on-device
speech recognition library and INT4 language packs published by Telegram
Messenger.

- Library source: https://github.com/dkaraush/tinyasr
- Model packs: https://huggingface.co/TelegramMessenger/TinyASR
- Licence: GNU General Public License v3.0 or later (GPL-3.0-or-later),
  for both the library and the model packs.
- Voice activity detection inside TinyASR uses Silero VAD (MIT).

The `tinyasr-cli` program in a LiveDub release is built from
`tinyasr-cli.c` in this folder, linked with the TinyASR library at the
pinned upstream commit named in the release workflow. Its source is this
repository; the TinyASR library source is the upstream repository above.
The English + Persian model pack (`en-fa.tzf.gz`, about 30 MB) and the
Silero VAD file are downloaded by the local engine at setup time from the
TelegramMessenger/TinyASR model repository, so speech recognition runs
fully on the user's computer and no audio leaves the device.


## ffmpeg

Desktop packages bundle a static ffmpeg build for video dubbing
(Windows: gyan.dev essentials build; Linux: johnvansickle.com static
build; macOS: eugeneware ffmpeg-static build). ffmpeg is licensed under the
GPL-3.0-or-later (builds include GPL components such as libx264).
Source: https://ffmpeg.org/download.html and the build providers above.
If ffmpeg is missing from an older install, LiveDub downloads the same
build automatically when a video dub starts.
