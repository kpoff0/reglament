@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" goto setup
if not exist "frontend\dist\index.html" goto setup
set "CLOUD=%CD%\imports"
if not exist "%CLOUD%" mkdir "%CLOUD%"
if not defined IMPORT_ROOT set "IMPORT_ROOT=%CLOUD%"
if not defined REGLAMENT_PORT set "REGLAMENT_PORT=8765"
if defined DATABASE_URL goto launch
if not exist ".runtime\package\native\bin\pg_ctl.exe" goto setup

set "PGBIN=%CD%\.runtime\package\native\bin"
set "PGDATA=%CD%\.runtime\postgres-data"
set "PGHOST=127.0.0.1"
if not defined REGLAMENT_PG_PORT set "REGLAMENT_PG_PORT=55467"
set "PGPORT=%REGLAMENT_PG_PORT%"
set "PGUSER=reglament"
set "PGDATABASE=postgres"
if not exist ".runtime\postgres-password.txt" (
  if exist "%PGDATA%\PG_VERSION" (
    echo PostgreSQL password file is missing.
    exit /b 1
  )
  ".venv\Scripts\python.exe" -c "from pathlib import Path; from secrets import token_urlsafe; Path('.runtime/postgres-password.txt').write_text(token_urlsafe(32), encoding='ascii')" || exit /b 1
)
set /p PGPASSWORD=<".runtime\postgres-password.txt"
if not exist "%PGDATA%\PG_VERSION" (
  call :init_postgres || goto init_fail
)
"%PGBIN%\pg_ctl.exe" status -D "%PGDATA%" >nul 2>nul || call :start_postgres || goto start_fail

:launch
".venv\Scripts\python.exe" -m uvicorn backend.main:app --host 127.0.0.1 --port "%REGLAMENT_PORT%"
exit /b %errorlevel%

:init_fail
echo PostgreSQL initialization failed. Log: .runtime\postgres-init.log
type ".runtime\postgres-init.log"
exit /b 1

:start_fail
echo PostgreSQL startup failed. Log: .runtime\postgres.log
exit /b 1

:setup
echo Run setup-windows.cmd first.
exit /b 1

:init_postgres
"%PGBIN%\initdb.exe" -D "%PGDATA%" -U "%PGUSER%" --auth=scram-sha-256 --pwfile=".runtime\postgres-password.txt" --encoding=UTF8 --no-locale >".runtime\postgres-init.log" 2>&1
if "%errorlevel%"=="0" exit /b 0
if exist "%PGDATA%\PG_VERSION" exit /b 1
findstr /i /c:"0xC0000005" ".runtime\postgres-init.log" >nul || exit /b 1
echo Retrying PostgreSQL initialization after Windows error 0xC0000005.
"%PGBIN%\initdb.exe" -D "%PGDATA%" -U "%PGUSER%" --auth=scram-sha-256 --pwfile=".runtime\postgres-password.txt" --encoding=UTF8 --no-locale >>".runtime\postgres-init.log" 2>&1
exit /b %errorlevel%

:start_postgres
"%PGBIN%\pg_ctl.exe" start -D "%PGDATA%" -l ".runtime\postgres.log" -o "-h 127.0.0.1 -p %PGPORT%" -w -t 45
if "%errorlevel%"=="0" exit /b 0
"%PGBIN%\pg_ctl.exe" status -D "%PGDATA%" >nul 2>nul
if "%errorlevel%"=="0" exit /b 0
echo Retrying PostgreSQL startup once.
"%PGBIN%\pg_ctl.exe" start -D "%PGDATA%" -l ".runtime\postgres.log" -o "-h 127.0.0.1 -p %PGPORT%" -w -t 45
exit /b %errorlevel%
