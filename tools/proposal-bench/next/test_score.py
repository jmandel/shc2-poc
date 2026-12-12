import csv
import tempfile
import unittest
from pathlib import Path

import score


class PairedTests(unittest.TestCase):
    def test_historical_targets(self):
        expected = {
            "samples": (69, 62626, 48, 69),
            "independent": (42, 116310, 20, 29),
            "mutations": (3702, 5676005, 2345, 3511),
        }
        for name, want in expected.items():
            rows = score.read(score.BASE / (name + ".csv"))
            sizes = [int(r["size"]) for r in rows.values()]
            self.assertEqual(
                (
                    len(rows),
                    sum(sizes),
                    *[sum(x <= score.BUDGET["listed"][v] for x in sizes) for v in (25, 40)],
                ),
                want,
            )
            for row in rows.values():
                self.assertEqual(
                    int(row["size"]), 3 + sum(int(row[k]) for k in ("header", "arith", "text", "raw"))
                )

    def test_losses_and_changed_input(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            rows = score.read(score.BASE / "samples.csv")
            r = next(iter(rows.values()))
            r["size"] = "4200"

            def save():
                with (root / "samples.csv").open("w") as f:
                    writer = csv.DictWriter(f, fieldnames=r.keys())
                    writer.writeheader()
                    writer.writerows(rows.values())

            save()
            score.score(root, score.BASE, root)
            self.assertIn("listed/V40", (root / "losses.csv").read_text())
            r["sha"] = "wrong"
            save()
            with self.assertRaisesRegex(ValueError, "Input changed"):
                score.score(root, score.BASE, root)

    def test_both_directions_and_oversize(self):
        self.assertEqual(score.fit([(1179, 1180), (1180, 1179), (1500, 1600)], 1179), [1, 1, 1, 1])


if __name__ == "__main__":
    unittest.main()
