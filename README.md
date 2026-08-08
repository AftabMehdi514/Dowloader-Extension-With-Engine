# DownloaderApp browser extension

## Exact paths (use ONLY these)

| What | Path |
|------|------|
| **Extension folder** (Chrome → Load unpacked) | `E:\Grand Dev WorSpace\GDW_1\DownloderApp\browser-extension\extension` |
| **Engine start file** | `E:\Grand Dev WorSpace\GDW_1\DownloderApp\browser-extension\companion\start.bat` |
| Wipeable cache / temp | `F:\Cache\DownloaderExt` |
| Finished videos | `%USERPROFILE%\Downloads` |

Do **not** load `DownloaderApp-extension` or any zip — those are obsolete.

## How to run

1. Double-click **`companion\start.bat`** and keep that window open.
2. Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → select the **`extension`** folder above.
3. Open a video page (YouTube / Facebook / Instagram / TikTok / X). Click **Download**.

## Engine API (local)

- `http://127.0.0.1:17865/health`
- Async format fetch: `POST /info/start` → poll `GET /info-job/{id}`
- Download: `POST /download` → poll `GET /job/{id}`
- Open folder: `POST /open-folder`

Uses system `yt-dlp` + `ffmpeg`. Cookies come from the extension (never `--cookies-from-browser`).

## Source of truth for rebuilds

Edit `ENGINE_REQUIREMENTS.txt`, then ask the agent to rebuild.
