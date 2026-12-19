import tempfile
import unittest
from pathlib import Path
from unittest import mock

import pandas as pd

import phase1


def runs(**p99: list[float]) -> pd.DataFrame:
    """ผลจำลอง p99 ของแต่ละ policy ต่อรอบ ที่โหลด 60% และ 85%"""
    return pd.DataFrame([
        {"level": level, "rps": rps, "policy": policy, "rep": rep, "latency_p50": v / 4, "latency_p95": v / 2, "latency_p99": v * rps / 1000}
        for level, rps in [("load60", 1000), ("load85", 2000)] for policy, values in p99.items() for rep, v in enumerate(values, 1)])


class Phase1Test(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.out = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_overhead_pairs_runs_of_the_same_round(self):
        added = phase1.overhead(runs(direct=[1.0, 5.0], rr=[1.4, 5.2]), self.out)
        self.assertEqual(added.latency_p99.round(3).tolist(), [0.4, 0.2, 0.8, 0.4])
        self.assertTrue((self.out / "lb-overhead.png").exists())

    def test_baselines_draws_every_policy_at_every_load(self):
        table = phase1.baselines(runs(rr=[90, 100], wrr=[70, 72], wlc=[40, 44]), self.out)
        self.assertEqual(len(table), 6)
        self.assertEqual(table[(table.level == "load85") & (table.policy == "wlc")].p99.item(), 84)
        self.assertTrue((self.out / "baselines.png").exists())

    def test_overloaded_policy_does_not_flatten_the_others(self):
        with mock.patch.object(phase1, "bar_axes", wraps=phase1.bar_axes) as axes:
            table = phase1.baselines(runs(rr=[6000, 6100], wrr=[70, 72], wlc=[40, 44]), self.out)
        self.assertEqual({call.args[2] for call in axes.call_args_list}, {180.0})
        self.assertEqual(table[(table.level == "load60") & (table.policy == "rr")].p99.item(), 6050)

    def test_speed_ratio_compares_full_load_only(self):
        rows = [("sweep", mode, host, "query", 1, 0, ms) for mode, scale in [("full", 1), ("idle", 9)]
                for host, ms in [("B1", 3.0 * scale), ("B2", 2.0), ("B3", 2.0)] for _ in range(3)]
        rows += [(w, m, b, t, s, k, ms) for w, m, b, t, s, k, ms in [("sweep", "full", b, t, 1, 0, ms) for t in ("image", "compress", "telemetry") for b, ms in [("B1", 4.0), ("B2", 2.0)]]]
        pd.DataFrame(rows, columns=["workload", "mode", "backend", "type", "size", "kernel", "service_ms"]).to_csv(self.out / "service-times.csv.gz", index=False)
        cost = phase1.speed_ratio(self.out, None, self.out)
        self.assertEqual(cost.ratio.loc["query"].item(), 1.5)
        self.assertTrue((self.out / "speed-ratio.png").exists())


if __name__ == "__main__":
    unittest.main()
