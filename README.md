# Load Balancing Thesis

ศึกษาว่า Machine Learning ช่วย Load Balancing ได้คุ้มเมื่อไหร่ โดยทดลองบน server จริง 3 เครื่องที่ความเร็วไม่เท่ากัน

```mermaid
flowchart LR
  subgraph H[headnode]
    G["ตัวยิงโหลด<br/>ยิง request ตามตารางเวลา"] -->|HTTP| L["load balancer<br/>เลือก server ด้วย policy"]
  end
  subgraph N1["node1 (ช้า)"]
    B1["backend B1<br/>3 workers"]
  end
  subgraph N2["node2 (เร็ว)"]
    B2["backend B2<br/>3 workers"]
    B3["backend B3<br/>3 workers"]
    B4["backend B4<br/>3 workers"]
  end
  L --> B1 & B2 & B3 & B4
```

## ลองในเครื่องตัวเอง

ใช้ Linux (บน Windows ใช้ WSL) และ Node.js 26

```bash
npm ci
npm run check
./scripts/labctl --cluster configs/local.yaml start --policy wlc
node apps/loadgen/src/main.ts --target http://127.0.0.1:18080 --workload configs/workloads/mixed.yaml --rps 70 --seconds 10
./scripts/labctl --cluster configs/local.yaml stop
```

## อยู่ตรงไหน

| โฟลเดอร์ | หน้าที่ |
|---|---|
| `apps/backend` | server ที่ทำงานคำนวณจริง 4 ประเภท |
| `apps/lb` | load balancer อัลกอริทึมอยู่ใน `src/policies/` ไฟล์ละตัว |
| `apps/loadgen` | ตัวยิงโหลดและตัววัดความเร็วของ server |
| `apps/labctl` | คำสั่งเดียวที่คุมทั้ง 3 เครื่อง |
| `packages/shared` | โค้ดที่ทุกตัวใช้ร่วมกัน |
| `configs` | ผังเครื่อง, workload และการทดลอง |
| `analysis` | สถิติและกราฟ (Python) |

## เอกสาร

- [ระบบทำงานอย่างไร และทำไมออกแบบแบบนี้](docs/architecture.md)
- [วิธีแก้โค้ด เปิด PR และ deploy](docs/workflow.md)
- [วิธีรันการทดลองและอ่านผล](docs/experiments.md)
