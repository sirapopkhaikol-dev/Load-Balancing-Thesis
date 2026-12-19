"""กราฟและตารางของด่านที่ 1: ระบบทดลองวัดผลได้น่าเชื่อถือพอไหม

    python analysis/phase1.py [โฟลเดอร์ปลายทาง]

อ่านจาก ../results ถ้าการทดลองไหนยังไม่ได้รันจะข้ามรูปนั้น
"""

import sys
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

import lab
from style import AXIS, BLUE, INK, MUTED, POLICY, rounded_barh, save, title

TASKS = {"telemetry": "telemetry  (ทศนิยม)", "compress": "compress  (จำนวนเต็ม)", "query": "query  (memory)", "image": "image  (CPU)"}


def reference(ax, x: float, text: str) -> None:
    ax.axvline(x, color=MUTED, linewidth=1.5, linestyle=(0, (4, 2.7)), zorder=4)
    ax.annotate(text, (x, 1), xycoords=("data", "axes fraction"), xytext=(5, 2), textcoords="offset points",
                color=MUTED, fontsize=9.5, va="bottom")


def bar_axes(ax, labels: list[str], limit: float, xlabel: str) -> None:
    ax.set(xlim=(0, limit), ylim=(len(labels) - 0.5, -0.5), yticks=range(len(labels)), yticklabels=labels, xlabel=xlabel)
    ax.tick_params(axis="y", labelcolor=INK)
    ax.grid(axis="y", visible=False)
    ax.spines["bottom"].set_visible(False)
    ax.spines["left"].set_color(AXIS)


def speed_ratio(calibration: Path, weight: float, out: Path) -> pd.DataFrame:
    """node2 เร็วกว่า node1 กี่เท่า แยกตามประเภทงาน (วัดตอนทุก worker ทำงานเต็ม)"""
    d = pd.read_csv(calibration / "service-times.csv.gz")
    d = d[(d.workload == "sweep") & (d["mode"] == "full")].assign(host=lambda x: np.where(x.backend == "B1", "node1", "node2"))
    cost = d.groupby(["type", "size", "kernel", "host"]).service_ms.median().unstack("host")
    cost["ratio"] = cost.node1 / cost.node2
    ratio = np.exp(np.log(cost.ratio).groupby("type").mean()).sort_values(ascending=False)

    fig, ax = plt.subplots(figsize=(8.4, 3.9))
    fig.subplots_adjust(left=0.24, right=0.95, top=0.72, bottom=0.15)
    title(fig, "node2 เร็วกว่า node1 ไม่เท่ากันในแต่ละประเภทงาน",
          "เวลาทำงานบน node1 หารด้วย node2 ตอนเครื่องทำงานเต็ม เฉลี่ยจากทุกขนาดงาน")
    bar_axes(ax, [TASKS[t] for t in ratio.index], 2.0, "เร็วกว่ากี่เท่า")
    for i, v in enumerate(ratio):
        rounded_barh(ax, i, v, BLUE)
        ax.annotate(f"{v:.2f}×", (v, i), xytext=(6, 0), textcoords="offset points", va="center", fontweight="semibold")
    reference(ax, weight, f"น้ำหนักค่าเดียวที่ใช้กับทุกงาน {weight:.2f}×")
    save(fig, out / "speed-ratio.png")
    return cost


def overhead(runs: pd.DataFrame, out: Path) -> pd.DataFrame:
    """เวลาที่ LB เพิ่มเข้ามา = ผ่าน LB ลบด้วยยิงตรง จับคู่รอบที่ใช้ request ชุดเดียวกัน"""
    metrics = {"latency_p50": "p50", "latency_p95": "p95", "latency_p99": "p99"}
    wide = runs.pivot_table(index=["rps", "rep"], columns="policy", values=list(metrics))
    added = pd.DataFrame({m: wide[m]["rr"] - wide[m]["direct"] for m in metrics})
    levels = sorted(runs.rps.unique())

    fig, axes = plt.subplots(1, len(levels), figsize=(8.4, 3.5), sharey=True)
    fig.subplots_adjust(left=0.08, right=0.97, top=0.62, bottom=0.17, wspace=0.12)
    worst = added.max().max()
    title(fig, f"LB เพิ่มเวลา{'ไม่ถึง' if added.groupby('rps').mean().max().max() < 1 else 'เกิน'} 1 ms แม้ที่ p99",
          "latency ผ่าน LB ลบด้วยยิงตรงไปที่ backend เส้นบางคือค่าต่ำสุดถึงสูงสุดของแต่ละรอบ")
    for ax, rps in zip(np.atleast_1d(axes), levels):
        bar_axes(ax, list(metrics.values()), max(1.25, worst * 1.15), "ms ที่เพิ่มขึ้น")
        ax.text(0, 1.2, f"{rps:,.0f} request/วินาที", transform=ax.transAxes, fontweight="semibold")
        for i, m in enumerate(metrics):
            v = added.loc[rps, m]
            rounded_barh(ax, i, v.mean(), BLUE)
            ax.plot([v.min(), v.max()], [i, i], color=INK, linewidth=1, zorder=5)
            ax.annotate(f"{v.mean():.2f}", (max(v.max(), v.mean()), i), xytext=(6, 0), textcoords="offset points", va="center", fontweight="semibold")
        reference(ax, 1, "เกณฑ์ 1 ms")
    save(fig, out / "lb-overhead.png")
    return added


def baselines(runs: pd.DataFrame, out: Path) -> pd.DataFrame:
    """p99 ของแต่ละอัลกอริทึมที่แต่ละระดับโหลด"""
    levels = sorted(runs.level.unique(), key=lambda s: int(s.removeprefix("load")))
    fig, axes = plt.subplots(1, len(levels), figsize=(8.4, 3.7), sharey=True)
    fig.subplots_adjust(left=0.27, right=0.95, top=0.66, bottom=0.16, wspace=0.14)
    table = []
    for ax, level in zip(np.atleast_1d(axes), levels):
        part = runs[runs.level == level]
        means = {p: lab.mean_ci(part[part.policy == p].latency_p99) for p in POLICY}
        bar_axes(ax, [POLICY[p][0] for p in POLICY], max(part.latency_p99) * 1.22, "p99 (ms)")
        ax.text(0, 1.06, f"โหลด {level.removeprefix('load')}%", transform=ax.transAxes, fontweight="semibold")
        for i, p in enumerate(POLICY):
            v = part[part.policy == p].latency_p99
            rounded_barh(ax, i, v.mean(), POLICY[p][1])
            ax.plot([v.min(), v.max()], [i, i], color=INK, linewidth=1, zorder=5)
            ax.annotate(f"{v.mean():.0f}", (v.max(), i), xytext=(6, 0), textcoords="offset points", va="center", fontweight="semibold")
            table.append({"level": level, "policy": p, "p99": means[p][0], "ci": means[p][1]})
    title(fig, "ยิ่งรู้สถานะของ server มาก p99 ยิ่งต่ำ", "workload แบบผสม เฉลี่ยหลายรอบ เส้นบางคือค่าต่ำสุดถึงสูงสุดของแต่ละรอบ")
    save(fig, out / "baselines.png")
    return pd.DataFrame(table)


def main() -> None:
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else lab.RESULTS.parent / "notes" / "figures"
    pd.set_option("display.width", 160)

    def section(name, build):
        print(f"\n== {name}")
        try:
            print(build().round(3).to_string())
        except FileNotFoundError as missing:
            print("ข้าม:", missing)

    def calibrated():
        done = sorted(p.parent for p in (lab.RESULTS / "calibration").glob("*/capacity.json") if "sweep" in p.read_text())
        if not done:
            raise FileNotFoundError("ยังไม่มีผล labctl calibrate sweep")
        return speed_ratio(done[-1], 1.45, out)

    def repeatability():
        p99 = lab.load_runs("repeatability").latency_p99
        return pd.DataFrame({"p99 แต่ละรอบ": p99, "ต่างจากค่าเฉลี่ย %": (p99 / p99.mean() - 1) * 100})

    section("ความเร็วของแต่ละงาน", calibrated)
    section("เวลาที่ LB เพิ่ม", lambda: overhead(lab.load_runs("overhead"), out))
    section("วัดซ้ำได้แค่ไหน", repeatability)
    section("อัลกอริทึมพื้นฐาน", lambda: baselines(lab.load_runs("baselines"), out))


if __name__ == "__main__":
    main()
