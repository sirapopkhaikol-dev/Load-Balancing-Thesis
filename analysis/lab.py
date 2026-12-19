"""อ่านผลที่ labctl เก็บไว้ แล้วสรุปเป็นตารางหนึ่งแถวต่อการรันหนึ่งครั้ง"""

import json
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import stats

RESULTS = Path(__file__).resolve().parents[2] / "results"


def load_runs(name: str, root: Path = RESULTS) -> pd.DataFrame:
    rows = []
    for meta_file in sorted((root / name).glob("*/*/*/rep*/meta.json")):
        run = meta_file.parent
        meta = json.loads(meta_file.read_text())
        summary = json.loads((run / "summary.json").read_text())
        usage = resources(run, meta)
        rows.append({
            "workload": meta["workload"], "level": meta["level"], "policy": meta["policy"], "rep": meta["rep"],
            "rps": meta["rps"],
            **{f"latency_{k}": v for k, v in summary["latencyMs"].items()},
            "lag_p99": summary["lagMs"]["p99"], "lag_max": summary["lagMs"]["max"],
            "throughput": summary["throughputRps"], "error_rate": summary["errorRate"], "requests": summary["requests"],
            **usage, "path": str(run),
        })
    if not rows:
        raise FileNotFoundError(f"no finished runs in {root / name}")
    return pd.DataFrame(rows)


def resources(run: Path, meta: dict) -> dict:
    """CPU เฉลี่ยของแต่ละ backend หลัง warm-up และสัดส่วนเวลาที่ถูกโปรแกรมอื่นแย่ง CPU"""
    r = pd.read_csv(run / "resources.csv")
    e = meta["experiment"]
    r = r[(r.at_ms >= e["warmup"] * 1000) & (r.at_ms <= e["seconds"] * 1000)]
    out = {f"cpu_{backend}": group.cpu.mean() for backend, group in r.groupby("id")}
    span = r.groupby("id").agg(wait=("cpu_wait_ms", np.ptp), time=("at_ms", np.ptp))
    workers = sum(b["workers"] for b in meta["backends"])
    out["cpu_stolen"] = span.wait.sum() / (span.time.mean() * workers) if len(span) and span.time.mean() > 0 else np.nan
    return out


def load_requests(path: str | Path, warmup_s: float) -> pd.DataFrame:
    d = pd.read_csv(Path(path) / "requests.csv.gz", keep_default_na=False, na_values={"queue_ms": "", "service_ms": "", "decision_us": ""})
    return d[d.at_ms >= warmup_s * 1000]


def nearest_rank(values, q: float) -> float:
    """percentile แบบเดียวกับตัวยิงโหลด (apps/loadgen/src/summary.ts)"""
    v = np.sort(np.asarray(values))
    return float(v[max(0, int(np.ceil(q / 100 * len(v))) - 1)])


def mean_ci(values, confidence: float = 0.95) -> tuple[float, float]:
    """ค่าเฉลี่ย และครึ่งความกว้างของช่วงเชื่อมั่น (t-distribution เพราะจำนวนรอบน้อย)"""
    v = np.asarray(values, dtype=float)
    if len(v) < 2:
        return float(v.mean()), float("nan")
    half = stats.t.ppf((1 + confidence) / 2, len(v) - 1) * v.std(ddof=1) / np.sqrt(len(v))
    return float(v.mean()), float(half)


def compare(runs: pd.DataFrame, baseline: str, metric: str = "latency_p99") -> pd.DataFrame:
    """เทียบแต่ละ policy กับ baseline แบบจับคู่รอบที่เจอ request ชุดเดียวกัน คืนเป็น % (ติดลบ = เร็วกว่า)"""
    wide = runs.pivot_table(index=["workload", "level", "rep"], columns="policy", values=metric)
    rows = []
    for (workload, level), group in wide.groupby(level=["workload", "level"]):
        for policy in wide.columns.drop(baseline):
            ratio = np.log(group[policy] / group[baseline]).dropna()
            if ratio.empty:
                continue
            mean, half = mean_ci(ratio)
            rows.append({
                "workload": workload, "level": level, "policy": policy, "pairs": len(ratio),
                "diff_pct": (np.exp(mean) - 1) * 100,
                "low_pct": (np.exp(mean - half) - 1) * 100, "high_pct": (np.exp(mean + half) - 1) * 100,
            })
    return pd.DataFrame(rows)
