@echo off
chcp 65001 >nul
title STEP 3D Viewer (PC & Mobile Ready)
cd /d "%~dp0"

set "PATH=C:\Program Files\nodejs;%USERPROFILE%\.cargo\bin;%USERPROFILE%\.rustup\toolchains\stable-x86_64-pc-windows-gnu\lib\rustlib\x86_64-pc-windows-gnu\bin\self-contained;%PATH%"

if not exist "src\wasm-pkg\step_wasm_bg.wasm" (
    echo [1/2] Building Rust WebAssembly module...
    call npm.cmd run build:wasm
    if errorlevel 1 (
        echo [ERROR] Failed to build Rust WASM!
        pause
        exit /b 1
    )
)

echo.
echo ============================================================
echo   STEP 3D Viewer (React + Rust WebAssembly)
echo   - Open "Local:" URL on this PC
echo   - Open "Network:" URL on Mobile/Other PC (same Wi-Fi)
echo   - Add new STEP files to: "%~dp0public\step-files"
echo     then run bake-models.bat for instant mobile loading!
echo ============================================================
echo.

call npm.cmd run dev -- --host --open
pause
