@echo off
rem ---- MSVC env wrapper: avoid Git usr/bin/link.exe shadowing and broken vcvars64 ----
set "MSVC=D:\Env\VisualStudioCC\core\VC\Tools\MSVC\14.51.36231"
set "SDK=C:\Program Files (x86)\Windows Kits\10"
set "SDKVER=10.0.26100.0"
set "PATH=%MSVC%\bin\Hostx64\x64;%PATH%"
set "INCLUDE=%MSVC%\include;%SDK%\Include\%SDKVER%\ucrt;%SDK%\Include\%SDKVER%\um;%SDK%\Include\%SDKVER%\shared;%SDK%\Include\%SDKVER%\winrt"
set "LIB=%MSVC%\lib\x64;%SDK%\Lib\%SDKVER%\ucrt\x64;%SDK%\Lib\%SDKVER%\um\x64"
cd /d "%~dp0"
rem 内置 Agent：确保 goose-acp 存在于 src-tauri/binaries（幂等，已存在则跳过）
node scripts\ensure-goose-acp.mjs
if errorlevel 1 exit /b %errorlevel%
pushd src-tauri
cargo build --bin lightr-launch --bin lightr-ask-mcp --bin lightr-browser-mcp --bin lightr-kb-mcp --bin lightr-office-mcp --bin lightr-image-mcp
if errorlevel 1 exit /b %errorlevel%
popd
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\smoke-lightr-ask-mcp.ps1 -Configuration debug
if errorlevel 1 exit /b %errorlevel%
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\smoke-lightr-browser-mcp.ps1 -Configuration debug
if errorlevel 1 exit /b %errorlevel%
pnpm tauri dev %*
