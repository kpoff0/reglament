@echo off
setlocal
cd /d "%~dp0"
if not exist ".runtime" mkdir ".runtime"
if not exist ".runtime\uv.exe" (
  curl.exe -fsSL "https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-pc-windows-msvc.zip" -o ".runtime\uv.zip" || goto fail
  tar.exe -xf ".runtime\uv.zip" -C ".runtime" || goto fail
)
if not exist ".runtime\package\native\bin\pg_ctl.exe" (
  curl.exe -fsSL "https://registry.npmjs.org/@embedded-postgres/windows-x64/-/windows-x64-17.12.0-beta.19.tgz" -o ".runtime\postgres.tgz" || goto fail
  tar.exe -xf ".runtime\postgres.tgz" -C ".runtime" || goto fail
)
set "UV_PYTHON_INSTALL_DIR=%CD%\.runtime\python"
set "UV_LINK_MODE=copy"
if not exist ".venv\Scripts\python.exe" (
  ".runtime\uv.exe" python install 3.12 || goto fail
  ".runtime\uv.exe" venv --python 3.12 || goto fail
)
".runtime\uv.exe" pip install --python ".venv\Scripts\python.exe" -r "backend\requirements.txt" || goto fail
if exist "frontend\dist\index.html" goto ready
pushd frontend
where pnpm >nul 2>nul
if errorlevel 1 (
  call npx --yes pnpm@11.25.0 install --frozen-lockfile && call npx --yes pnpm@11.25.0 build
) else (
  call pnpm install --frozen-lockfile && call pnpm build
)
if not "%errorlevel%"=="0" goto frontend_fail
popd
:ready
echo Setup complete. Run start-windows.cmd.
exit /b 0

:frontend_fail
popd
:fail
echo Setup failed. Check the output above.
exit /b 1
