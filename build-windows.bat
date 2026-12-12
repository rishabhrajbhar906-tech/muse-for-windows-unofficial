@echo off
cd /d %~dp0
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get the LTS version from https://nodejs.org then run this again.
  pause
  exit /b 1
)
echo Installing dependencies...
call npm install
if errorlevel 1 ( echo npm install failed. & pause & exit /b 1 )
echo Building Windows installer + portable exe...
call npm run dist:win
if errorlevel 1 ( echo Build failed. & pause & exit /b 1 )
echo.
echo Done. Your installer is in the dist folder.
explorer dist
pause
