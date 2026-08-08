@echo off
setlocal EnableExtensions
title DownloaderApp Engine
cd /d "%~dp0"

REM Cache / temp on F: (wipeable) — never dump on C:
if not exist "F:\Cache\DownloaderExt" mkdir "F:\Cache\DownloaderExt"
if not exist "F:\Cache\DownloaderExt\logs" mkdir "F:\Cache\DownloaderExt\logs"

set "PY="
where python >nul 2>&1 && set "PY=python"
if not defined PY (
  where py >nul 2>&1 && set "PY=py -3"
)
if not defined PY (
  echo [ERROR] Python not found on PATH.
  echo Install Python 3.12+ and ensure "python" works in a new terminal.
  pause
  exit /b 1
)

echo.
echo ============================================
echo  DownloaderApp Engine
echo  Keep this window OPEN while using the extension.
echo  URL:  http://127.0.0.1:17865
echo  Cache: F:\Cache\DownloaderExt
echo ============================================
echo.

REM Quick yt-dlp check (do not install to C: here — use existing)
%PY% -c "import shutil,sys; p=shutil.which('yt-dlp'); sys.exit(0 if p else 1)" >nul 2>&1
if errorlevel 1 (
  %PY% -c "import yt_dlp" >nul 2>&1
  if errorlevel 1 (
    echo [WARN] yt-dlp not found. Attempting user install...
    %PY% -m pip install --user -U yt-dlp
  )
)

%PY% "%~dp0server.py"
set "EC=%ERRORLEVEL%"
echo.
if not "%EC%"=="0" (
  echo [ERROR] Engine exited with code %EC%
  echo See F:\Cache\DownloaderExt\logs\engine.log
)
pause
exit /b %EC%
