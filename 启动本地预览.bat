@echo off
chcp 65001 >nul
cd /d "%~dp0"
setlocal

rem ============================================================
rem  Local preview server launcher.
rem  Finds Node.js even when it is NOT on PATH:
rem    1) node on PATH
rem    2) WorkBuddy managed runtimes
rem    3) nvm-windows / fnm / volta
rem    4) common Program Files installs
rem ============================================================

set "NODE_EXE="

rem --- 1) already on PATH ---
where node >nul 2>nul
if not errorlevel 1 set "NODE_EXE=node"

rem --- 2) WorkBuddy managed node ---
if not defined NODE_EXE (
  for /d %%d in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do (
    if exist "%%d\node.exe" set "NODE_EXE=%%d\node.exe"
  )
)

rem --- 3) nvm-windows ---
if not defined NODE_EXE if exist "%APPDATA%\nvm" (
  for /d %%d in ("%APPDATA%\nvm\v*") do (
    if exist "%%d\node.exe" set "NODE_EXE=%%d\node.exe"
  )
)

rem --- 4) common global installs ---
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"

if not defined NODE_EXE (
  echo.
  echo [ERROR] Node.js not found.
  echo Please install Node.js from https://nodejs.org then run this again.
  echo.
  pause
  exit /b 1
)

echo.
echo Using Node: %NODE_EXE%
echo Preview will open at http://localhost:8080
echo Keep this window open. Press Ctrl+C to stop.
echo.

start "" http://localhost:8080/index.html
"%NODE_EXE%" build\serve.js

echo.
echo Server stopped.
pause
