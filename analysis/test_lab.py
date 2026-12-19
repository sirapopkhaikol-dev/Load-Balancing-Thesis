import gzip
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

import lab


def write_run(root: Path, policy: str, rep: int, scale: float) -> None:
    run = root / "exp" / "w" / "load50" / policy / f"rep{rep}"
    run.mkdir(parents=True)
    latency = np.arange(1, 101) * scale * rep
    rows = ["at_ms,type,size,kernel,lag_ms,latency_ms,status,error,backend,service_ms,queue_ms,decision_us"]
    rows += [f"{1000 + i},query,1,0,0,{v},200,,B1,1,0," for i, v in enumerate(latency)]
    (run / "requests.csv.gz").write_bytes(gzip.compress("\n".join(rows).encode()))
    q = {k: lab.nearest_rank(latency, p) for k, p in [("p50", 50), ("p95", 95), ("p99", 99), ("max", 100)]}
    (run / "summary.json").write_text(json.dumps({
        "latencyMs": {"mean": latency.mean(), **q}, "lagMs": {"p99": 0.1, "max": 0.2},
        "throughputRps": 100, "errorRate": 0, "requests": 100}))
    (run / "meta.json").write_text(json.dumps({
        "workload": "w", "level": "load50", "policy": policy, "rep": rep, "rps": 100,
        "experiment": {"warmup": 1, "seconds": 5}, "backends": [{"workers": 2}, {"workers": 2}]}))
    (run / "resources.csv").write_text("at_ms,id,cpu,cpu_wait_ms,memory,busy,queued\n" + "".join(
        f"{t * 1000},{b},{0.1 if t == 0 else 0.5},{t * 20},0.2,1,0\n" for t in range(5) for b in ("B1", "B2")))


class LabTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        for rep in (1, 2, 3):
            write_run(self.root, "slow", rep, 1.0)
            write_run(self.root, "fast", rep, 0.8)
        self.runs = lab.load_runs("exp", self.root)

    def tearDown(self):
        self.tmp.cleanup()

    def test_one_row_per_run(self):
        self.assertEqual(len(self.runs), 6)
        self.assertEqual(self.runs.query("policy == 'slow' and rep == 1").latency_p99.item(), 99)

    def test_warmup_is_excluded_and_contention_is_a_fraction(self):
        self.assertAlmostEqual(self.runs.cpu_B1.iloc[0], 0.5)
        # แต่ละ backend รอ CPU 20 ms ต่อวินาที รวม 2 ตัว = 40 ms จาก worker 4 ตัว x 1000 ms
        self.assertAlmostEqual(self.runs.cpu_stolen.iloc[0], 0.01)

    def test_percentile_matches_the_load_generator(self):
        d = lab.load_requests(self.runs.path.iloc[0], 1)
        self.assertEqual(len(d), 100)
        self.assertAlmostEqual(lab.nearest_rank(d.latency_ms, 99), self.runs.latency_p99.iloc[0])

    def test_paired_comparison_ignores_differences_between_reps(self):
        # แต่ละรอบหนักไม่เท่ากัน (x1, x2, x3) แต่ fast เร็วกว่า 20% ทุกรอบ การจับคู่จึงต้องได้ -20% พอดี
        row = lab.compare(self.runs, baseline="slow").iloc[0]
        self.assertAlmostEqual(row.diff_pct, -20)
        self.assertAlmostEqual(row.low_pct, -20)
        self.assertEqual(row.pairs, 3)

    def test_confidence_interval(self):
        mean, half = lab.mean_ci([9, 10, 11])
        self.assertAlmostEqual(mean, 10)
        self.assertAlmostEqual(half, 4.3027 / np.sqrt(3), places=3)


if __name__ == "__main__":
    unittest.main()
