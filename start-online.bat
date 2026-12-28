@echo off
title SS Marigold Online Tunnel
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

"%NODE_EXE%" online.js
pause
