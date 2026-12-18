@echo off
chcp 65001 >nul
title Pre-bake STEP Files for Instant PC & Mobile Viewing
cd /d "%~dp0"

set "PATH=C:\Program Files\nodejs;%USERPROFILE%\.cargo\bin;%USERPROFILE%\.rustup\toolchains\stable-x86_64-pc-windows-gnu\lib\rustlib\x86_64-pc-windows-gnu\bin\self-contained;%PATH%"

if not exist "src\wasm-pkg\step_wasm_bg.wasm" (
    echo [1/3] Building Rust WebAssembly module...
    call npm.cmd run build:wasm
    if errorlevel 1 (
        echo [ERROR] Rust WASM build failed.
        pause
        exit /b 1
    )
)

echo [1/2] Pre-baking all .step/.stp files in public\step-files\ ...
call npm.cmd run bake
if errorlevel 1 (
    echo [ERROR] Pre-bake failed!
    pause
    exit /b 1
)

echo.
echo [2/2] Building shareable static web app in dist\ ...
call npm.cmd run build
if errorlevel 1 (
    echo [ERROR] Frontend build failed!
    pause
    exit /b 1
)

echo.
echo ============================================================
echo   DONE! Pre-baked models are ready for PC & Mobile!
echo   - Local viewing (PC + Wi-Fi Mobile): double-click start-viewer.bat
echo   - Public sharing link: drag the "dist" folder to
echo     https://app.netlify.com/drop or Cloudflare Pages
echo ============================================================
echo.
pause
