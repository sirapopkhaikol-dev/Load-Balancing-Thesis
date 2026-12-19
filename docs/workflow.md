# แก้โค้ดแล้วเอาขึ้นเครื่องจริง

วิธีทำงานเหมือนเว็บทั่วไป ต่างแค่ production มี 3 เครื่อง

```mermaid
flowchart LR
  F["feature/x<br/>แก้โค้ดและ test"] -->|PR| D["dev-วันที่<br/>รวมงานของรอบนี้"]
  D -->|PR| M[main]
  M -->|labctl deploy| S["โฟลเดอร์ app/<br/>บนทั้ง 3 เครื่อง"]
  D -.->|"labctl deploy dev-วันที่<br/>ลองบนเครื่องจริงก่อน merge"| S
```

| งานเว็บ | ที่นี่ |
|---|---|
| localhost | `labctl --cluster configs/local.yaml start` |
| production | โฟลเดอร์ `app/` บนแต่ละเครื่อง ห้ามแก้ตรงนั้น |
| กด Deploy | `./scripts/labctl deploy` |
| กด Rollback | `./scripts/labctl deploy <commit เก่า>` |

conflict เกิดได้ที่เดียวคือตอน merge PR เครื่อง server แค่รับ commit ที่ merge เสร็จแล้ว จึงไม่มี conflict บน server

## ครั้งแรกบน PC

```bash
git clone https://github.com/sirapopkhaikol-dev/Load-Balancing-Thesis.git
cd Load-Balancing-Thesis && npm ci && npm run check
```

ตั้งอีเมลของ commit เป็นแบบ noreply ก่อน เพราะ repo เป็น public ใครก็เห็นอีเมลใน commit ได้ ดูที่อยู่ของตัวเองได้ที่ https://github.com/settings/emails

```bash
git config user.email "ID+USERNAME@users.noreply.github.com"
```

จะแก้บน headnode ใน `~/nonkun/dev` แทนก็ได้ ทำเหมือนกันทุกขั้น

## ทำงานหนึ่งรอบ

เริ่มจาก branch ของวันนั้น

```bash
git switch main && git pull
git switch -c dev-20270105
git push -u origin dev-20270105
```

แก้ทีละเรื่องใน feature branch

```bash
git switch -c feature/p2c-policy
npm run check
git add -A && git commit -m "feat(lb): add power of two choices"
git push -u origin feature/p2c-policy
```

จากนั้นบน GitHub: เปิด PR จาก `feature/p2c-policy` เข้า `dev-20270105` แล้ว merge เมื่ออยากลองบนเครื่องจริงให้รันบน headnode

```bash
./scripts/labctl deploy dev-20270105
```

พอใจแล้วเปิด PR จาก `dev-20270105` เข้า `main`, merge, ลบ branch แล้ว deploy ตัวจริง

```bash
./scripts/labctl deploy
```

## deploy ทำอะไรบ้าง

```mermaid
flowchart TD
  A[labctl deploy] --> B{มีการทดลองรันอยู่ไหม}
  B -->|มี| X[หยุด แจ้งเลข process]
  B -->|ไม่มี| C["หา commit ล่าสุดของ branch บน GitHub"]
  C --> D[ปิดโปรแกรมของเราทุกเครื่อง]
  D --> E{"มีคนแก้ไฟล์ใน app/ ไหม"}
  E -->|มี| Y["หยุด แสดงไฟล์ที่ถูกแก้<br/>(ไม่เขียนทับ)"]
  E -->|ไม่มี| F[ทั้ง 3 เครื่องไปที่ commit เดียวกัน]
```

ตัว `labctl` เองรันจาก `~/nonkun/dev` ถ้ารอบนั้นแก้ `labctl` ด้วย ให้ `git pull` ใน `dev/` บน headnode ก่อนสั่ง deploy

commit ที่ยังไม่ได้ push จะไม่ถูก deploy ผลการทดลองทุกครั้งจึงย้อนกลับไปหาโค้ดบน GitHub ได้เสมอ

## เมื่อเจอข้อความเหล่านี้

| ข้อความ | แปลว่า | ทำอย่างไร |
|---|---|---|
| `มีไฟล์ใน app ถูกแก้โดยตรง` | มีคนแก้โค้ดบน server | ย้ายการแก้ไปทำใน feature branch แล้ว `git -C ~/nonkun/app checkout .` บนเครื่องนั้น |
| `an experiment is running` | การทดลองยังไม่จบ | รอ หรือกด Ctrl+C ที่หน้าต่างนั้น |
| `not answering` หรือ `crashed on startup` | โปรแกรมเปิดไม่ขึ้น | อ่าน log ท้ายข้อความ ไฟล์เต็มอยู่ใน `~/nonkun/logs/` |
