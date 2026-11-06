@echo off
cd /d "%~dp0"
if not exist "node_modules\electron\dist\electron.exe" (
  echo Syzer Router kurulu degil veya eksik. Once Kur.cmd dosyasini calistirin.
  pause
  exit /b 1
)
start "" "node_modules\electron\dist\electron.exe" .
