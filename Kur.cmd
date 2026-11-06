@echo off
setlocal
cd /d "%~dp0"
title Syzer Router Kurulum
chcp 65001 >nul

where node >nul 2>nul
if errorlevel 1 goto nonode
for /f %%v in ('node -p "parseInt(process.version.slice(1))"') do set NODEMAJOR=%%v
if %NODEMAJOR% LSS 22 goto oldnode
goto run

:nonode
echo.
echo [HATA] Node.js bulunamadi.
goto tryinstall

:oldnode
echo.
echo [HATA] Node.js surumu eski (v%NODEMAJOR%). En az 22 gerekir.

:tryinstall
where winget >nul 2>nul
if errorlevel 1 goto manual
echo.
echo Node.js LTS, winget ile kuruluyor. Onay penceresi cikarsa izin verin...
winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
echo.
echo Node.js kurulumu bitti. Yeni surumun taninmasi icin bu pencereyi kapatip Kur.cmd dosyasini yeniden calistirin.
pause
exit /b 1

:manual
echo.
echo https://nodejs.org adresinden LTS surumunu kurun, sonra Kur.cmd dosyasini yeniden calistirin.
pause
exit /b 1

:run
node scripts\doctor.mjs --install
set RC=%ERRORLEVEL%
echo.
pause
exit /b %RC%
