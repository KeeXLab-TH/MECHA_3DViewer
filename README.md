# MECHA 3D Viewer (React + Rust WebAssembly)

เว็บแอปสำหรับเปิดดูไฟล์ CAD **STEP (AP214 / AP203 / AP242)** แบบ 3D บนทั้งคอมพิวเตอร์และมือถือ ประมวลผลด้วย **Rust WebAssembly** (`ruststep` + `truck-stepio` + `truck-meshalgo`) พร้อมระบบ **Pre-bake** (`.s3dz`) ให้เปิดโมเดลใหญ่ได้ทันทีไม่ต้องรอโหลด

## ฟีเจอร์หลัก
- อ่านไฟล์ STEP AP214 Assembly (รองรับ `ITEM_DEFINED_TRANSFORMATION` และสีจริงจาก SolidWorks ทั้งระดับ Body / Face / Assembly)
- แปลงไฟล์ STEP เป็นไฟล์บีบอัด `.s3dz` ล่วงหน้า เพื่อให้เปิดดูบนคอมและมือถือได้ภายในไม่กี่วินาที
- หมุน (Orbit), เลื่อน (Pan), ซูม (Zoom) รองรับทั้งเมาส์และระบบสัมผัสบนมือถือ (1 นิ้วหมุน / 2 นิ้วถ่างซูม-เลื่อน)
- โหมดแสดงผล: `Solid + Edges`, `Shaded`, `Wireframe`, `X-Ray`, เปิด/ปิดสีจริงจากไฟล์ STEP, มุมกล้องมาตรฐาน (`Iso`, `Front`, `Top`, `Right`, `Fit`)
- รองรับลากวางไฟล์ `.step` / `.stp` ใหม่บนหน้าเว็บเพื่อแปลงสดด้วย Rust WebAssembly ใน Web Worker

## วิธีอัปเดตโมเดล STEP ใหม่แล้ว Deploy ขึ้น Vercel
1. วางไฟล์ `.step` / `.stp` (Export จาก SolidWorks เป็น **STEP AP214** โดยติ๊ก `Export face/edge properties`) ในโฟลเดอร์ `public/step-files/`
2. ดับเบิลคลิก `bake-models.bat` (หรือรัน `npm run bake`) เพื่อสร้างไฟล์ `.s3dz` ใน `public/models/`
3. Push ขึ้น GitHub (`git add . && git commit -m "Update model" && git push`) → **Vercel** จะ auto-deploy ให้อัตโนมัติทันที!

## รันบนเครื่อง (Local + Wi-Fi มือถือ)
ดับเบิลคลิก `start-viewer.bat` หรือรัน:
```bash
npm install
npm run dev -- --host
```
