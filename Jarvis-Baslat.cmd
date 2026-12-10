@echo off
chcp 65001 >nul
title JARVIS
cd /d "%~dp0"
rem No MCP servers: the configured filesystem/git servers would expose every file on this PC.
set "JARVIS_MCP_SERVERS=none"
rem Keep JARVIS out of the logged-in Chrome. Delete this line to allow it to read Chrome tabs.
set "JARVIS_DISABLE=browser"
set "JARVIS_ALLOW_WRITES="
set "JARVIS_FILE_ROOTS="
start "" /min powershell -NoProfile -Command "Start-Sleep 6; Start-Process msedge http://localhost:5173"
call npm start
pause
