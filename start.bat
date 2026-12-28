@echo off
if not "%~1"=="min" (
  start "" /min "%~f0" min
  exit /b
)
title SS Marigold Local Server
cd /d "%~dp0"

set "NODE_EXE=node"
where node >nul 2>nul
if errorlevel 1 (
  if exist "%ProgramFiles%\nodejs\node.exe" (
    set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
  ) else (
    echo Node.js was not found. Please install Node.js LTS from https://nodejs.org/
    pause
    exit /b 1
  )
)

"%NODE_EXE%" server.js --open --auto-exit
if errorlevel 1 pause
