@echo off
chcp 65001 >nul
title Initial 3D Viewer — Pre-bake STEP Models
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

echo [1/2] Pre-baking .step/.stp files in public\step-files\ ...
call npm.cmd run bake
if errorlevel 1 (
    echo [ERROR] Pre-bake failed!
    pause
    exit /b 1
)

echo.
echo [2/2] Building production web app in dist\ ...
call npm.cmd run build
if errorlevel 1 (
    echo [ERROR] Frontend build failed!
    pause
    exit /b 1
)

echo.
echo ============================================================
echo   Initial 3D Viewer — Pre-baked models ready!
echo ============================================================
echo.
pause
