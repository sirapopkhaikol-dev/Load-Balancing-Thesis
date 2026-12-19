# รันการทดลองและอ่านผล

```mermaid
flowchart LR
  P[preflight<br/>เครื่องว่างไหม] --> C[calibrate<br/>ระบบรับได้เท่าไหร่]
  C --> R[run<br/>รันทุกแบบ]
  R --> A[analysis<br/>สถิติและกราฟ]
```

คำสั่งทั้งหมดรันบน headnode ในโฟลเดอร์ `~/nonkun/dev`

## 1. ดูว่าเครื่องว่าง

```bash
./scripts/labctl preflight
```

ไม่ผ่านถ้ามีงาน Slurm, มีโมเดลค้างใน Ollama หรือมีโปรแกรมอื่นใช้ CPU เกิน 10% คำสั่ง `calibrate` และ `run` ตรวจเรื่องนี้ให้เองก่อนเริ่มทุกครั้ง

## 2. วัดกำลังสูงสุดของระบบ

```bash
./scripts/labctl calibrate light mixed
```

ได้จำนวน request ต่อวินาทีที่ระบบรับไหว แล้วบันทึกลง `cluster.yaml` ให้ ระดับโหลด 70% ในการทดลองหมายถึง 70% ของเลขนี้ ทำใหม่เมื่อแก้ workload หรือโค้ดของ backend

## 3. รันการทดลอง

```bash
./scripts/labctl run configs/experiments/overhead.yaml
```

```yaml
name: overhead              # ชื่อโฟลเดอร์ของผล
policies: [direct, rr]      # direct = ยิงตรงไม่ผ่าน LB
workloads: [tiny]           # ไฟล์ใน configs/workloads
rps: [1500, 3000]           # หรือใช้ loads: [0.5, 0.7, 0.9]
repeats: 3
seconds: 20
warmup: 7                   # ตัดช่วงแรกทิ้ง
same_seed: false            # true = ทุกรอบใช้ request ชุดเดียวกัน ใช้ดูว่าระบบเองแกว่งแค่ไหน
```

แต่ละรอบรันครบทุกแบบในลำดับที่สุ่ม แล้วจึงขึ้นรอบใหม่ ถ้าเครื่องค่อยๆ ร้อนขึ้น ทุกอัลกอริทึมจะโดนเท่าๆ กัน

การทดลองชื่อเดียวกันต้องใช้โค้ดและการตั้งค่าเดียวกันทุกรอบ ถ้าแก้ไฟล์หรือ deploy โค้ดใหม่กลางทาง `run` จะไม่ยอมทำต่อ ให้ตั้ง `name` ใหม่

หยุดด้วย Ctrl+C ได้ตลอด หรือถ้าเครื่องดับก็ไม่เป็นไร สั่งคำสั่งเดิมอีกครั้งจะทำต่อเฉพาะรอบที่ยังไม่เสร็จ เมื่อจบ โปรแกรมทุกตัวจะถูกปิดให้เอง

## 4. อ่านผล

ผลอยู่ใน `~/nonkun/results/` ไม่เข้า git

```
results/overhead/
  setup.json         การตั้งค่าและ commit ที่ใช้ทั้งการทดลอง
results/overhead/tiny/rps3000/rr/rep1/
  summary.json       ตัวเลขสรุป
  requests.csv.gz    ผลของทุก request
  resources.csv      CPU, memory และคิวของ backend ทุกวินาที
  meta.json          policy, commit, workload และผัง backend ที่ใช้
```

| คอลัมน์ใน `requests.csv.gz` | ความหมาย |
|---|---|
| `at_ms` | เวลาตามตารางที่ต้องยิง |
| `lag_ms` | ยิงจริงช้ากว่าตารางเท่าไหร่ ควรใกล้ 0 |
| `latency_ms` | จากเวลาตามตารางจนได้คำตอบ |
| `status`, `error` | 200 คือสำเร็จ, 503 คิวเต็ม, 504 รอนานเกินไป, 0 ไม่ได้คำตอบ |
| `backend` | server ที่ทำงานนี้ |
| `queue_ms`, `service_ms` | เวลารอคิว และเวลาคำนวณ |
| `decision_us` | เวลาที่ policy ใช้เลือก server (ไมโครวินาที) |

ใน `resources.csv` ให้ดู `cpu_wait_ms` ด้วย ค่านี้คือเวลาสะสมที่ backend อยากทำงานแต่ไม่ได้ CPU ถ้าเพิ่มเร็วแปลว่ามีคนใช้เครื่องชนกับเรา รอบนั้นควรลบโฟลเดอร์แล้วรันใหม่
