import json
import unittest
from pathlib import Path

from cgm_parse import parse_cgm

ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / "HTEAM-04021-c2d.cgm"


class ParseSample(unittest.TestCase):
    @unittest.skipUnless(SAMPLE.exists(), "sample CGM is not in the workspace")
    def test_c2d_sample_hotspots_and_half_aligned_numbers(self) -> None:
        doc = parse_cgm(SAMPLE.read_bytes())
        self.assertAlmostEqual(doc["width"], 210.01, places=2)
        self.assertAlmostEqual(doc["height"], 296.98, places=2)
        texts = []
        hotspots = []

        def walk(objs):
            for obj in objs:
                if obj.get("hotspot"):
                    hotspots.append(obj)
                if obj["type"] == "text":
                    texts.append(obj)
                if obj["type"] == "group":
                    walk(obj["children"])

        for layer in doc["layers"]:
            walk(layer["objects"])
        self.assertEqual(len(hotspots), 4)
        numbers = [t for t in texts if t["text"] in {"1", "2", "3"}]
        self.assertEqual(len(numbers), 4)
        self.assertTrue(all(t["alignV"] == "half" for t in numbers))
        two = next(t for t in numbers if t["text"] == "2")
        self.assertAlmostEqual(two["x"], 59.869, places=2)
        self.assertAlmostEqual(two["y"], 136.980, places=2)


if __name__ == "__main__":
    unittest.main()
