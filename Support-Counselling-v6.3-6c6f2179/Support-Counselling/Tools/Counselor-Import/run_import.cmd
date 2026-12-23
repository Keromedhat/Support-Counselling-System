@echo off
cd /d "%~dp0"
chcp 65001 >nul
where py >nul 2>nul
if errorlevel 1 (
  python import_counselors.py --apply
) else (
  py -3 import_counselors.py --apply
)
pause
