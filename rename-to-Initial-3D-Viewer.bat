@echo off
chcp 65001 >nul
title Rename folder to D:\Initial-3D-Viewer
if /i not "%~dp0"=="%TEMP%\" (
    copy /y "%~f0" "%TEMP%\_rename_initial3d.bat" >nul
    start "" "%TEMP%\_rename_initial3d.bat"
    exit /b 0
)
cd /d D:\
echo กำลังเปลี่ยนชื่อโฟลเดอร์ D:\3Dviewer เป็น D:\Initial-3D-Viewer ...
echo (กรุณาปิดโปรแกรม IDE / Terminal ที่เปิดโฟลเดอร์ D:\3Dviewer ค้างไว้ก่อน แล้วกดปุ่มใดก็ได้)
pause
ren "D:\3Dviewer" "Initial-3D-Viewer"
if errorlevel 1 (
    echo [แจ้งเตือน] ยังมีโปรแกรมเปิดใช้งานโฟลเดอร์ D:\3Dviewer อยู่ กรุณาปิดโปรแกรมแล้วลองอีกครั้งครับ
) else (
    echo [สำเร็จ!] เปลี่ยนชื่อเป็น D:\Initial-3D-Viewer เรียบร้อยแล้ว!
    explorer "D:\Initial-3D-Viewer"
)
pause
