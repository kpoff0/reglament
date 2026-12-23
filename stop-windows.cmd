@echo off
setlocal
cd /d "%~dp0"
".runtime\package\native\bin\pg_ctl.exe" stop -D ".runtime\postgres-data" -m fast -w
