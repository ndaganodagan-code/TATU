@echo off
title TATU server
cd /d "%~dp0"
echo Starting TATU... keep this window open while you use the site.
start "" /min cmd /c "timeout /t 3 >nul & start http://localhost:8080/auth.html"
node server\serve.mjs
echo.
echo The TATU server stopped. Press any key to close this window.
pause >nul
