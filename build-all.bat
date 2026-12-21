@echo off
chcp 65001 >nul
title Build Initial 3D Viewer (Rust WASM + React)
cd /d "%~dp0"

set "PATH=C:\Program Files\nodejs;%USERPROFILE%\.cargo\bin;%USERPROFILE%\.rustup\toolchains\stable-x86_64-pc-windows-gnu\lib\rustlib\x86_64-pc-windows-gnu\bin\self-contained;%PATH%"

echo [1/2] Building Rust WebAssembly (release)...
call npm.cmd run build:wasm
if errorlevel 1 (
    echo [ERROR] Rust WASM build failed.
    pause
    exit /b 1
)

echo [2/2] Building Initial 3D Viewer frontend...
call npm.cmd run build
if errorlevel 1 (
    echo [ERROR] Frontend build failed.
    pause
    exit /b 1
)

echo.
echo Build succeeded! Run start-viewer.bat to launch Initial 3D Viewer.
pause
