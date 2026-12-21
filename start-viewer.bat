@echo off
chcp 65001 >nul
title Initial 3D Viewer — Initial Automation LAB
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
echo   Initial 3D Viewer — Initial Automation LAB
echo   - Open "Local:" URL on this PC
echo   - Open "Network:" URL on Mobile / Other PC (same Wi-Fi)
echo   - Drag and drop any .step / .stp file directly onto browser!
echo ============================================================
echo.

call npm.cmd run dev -- --host --open
pause
