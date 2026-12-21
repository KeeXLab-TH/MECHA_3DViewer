# Initial 3D Viewer — Initial Automation LAB

เว็บแอปสำหรับเปิดดูไฟล์ CAD **STEP (AP214 / AP203 / AP242)** แบบ 3D บนเบราว์เซอร์ทั้งคอมพิวเตอร์และมือถือ ประมวลผลด้วย **Rust WebAssembly** (`ruststep` + `truck-stepio` + `truck-meshalgo`) พร้อมธีม **Initial Automation LAB** และฟอนต์ **Noto Sans Thai**

## จุดเด่น
- **วางไฟล์แล้วเปิดได้เลย**: ลากไฟล์ `.step` / `.stp` มาวางบนหน้าเว็บ หรือกดปุ่ม **เปิดไฟล์** ประมวลผลด้วย Rust WebAssembly บนเครื่องทันที (ไม่ต้องรันสคริปต์แปลงก่อน)
- **จำไฟล์ที่เคยเปิดอัตโนมัติ (IndexedDB)**: เปิดไฟล์เดิมซ้ำได้ทันทีไม่ต้องรอแปลงใหม่
- **ผิวโค้งและเส้นโค้งเนียนคมชัด**: คำนวณความละเอียดตามรัศมีผิวโค้งจริง (วงกลม / ทรงกระบอก / Fillet / NURBS) พร้อม Smooth Normals และเส้นขอบ CAD คมชัด
- **รองรับ STEP AP214 Assembly & สีจริงจาก SolidWorks**: อ่านตำแหน่งประกอบ (`ITEM_DEFINED_TRANSFORMATION`) และสีชิ้นส่วน/พื้นผิว (`COLOUR_RGB`) ครบถ้วน
- **ใช้งานลื่นทั้งคอมและมือถือ**: รองรับเมาส์และมัลติทัช (1 นิ้วหมุน · 2 นิ้วซูม/เลื่อน)

## วิธีรันบนเครื่อง (Local + Wi-Fi มือถือ)
ดับเบิลคลิก `start-viewer.bat` หรือรัน:
```bash
npm install
npm run dev -- --host
```

## วิธีอัปเดตโมเดลหลักสำหรับเผยแพร่ขึ้น Vercel (ทางเลือก)
1. วางไฟล์ `.step` / `.stp` ใน `public/step-files/`
2. ดับเบิลคลิก `bake-models.bat` (สร้างไฟล์ `.s3dz` ใน `public/models/`)
3. Push ขึ้น GitHub → Vercel จะอัปเดตให้อัตโนมัติ
