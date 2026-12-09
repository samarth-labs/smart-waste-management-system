@echo off
title SmartWaste - Nashik Operations Server
cd /d "%~dp0"
echo Starting SmartWaste Operations Server on http://127.0.0.1:5000 ...
start "" http://127.0.0.1:5000
python app.py
pause
