"""Numbers of the wood map for tests/cite-values.test.ts, calculated without PureJsImage.

Run from the root of the repository, with NumPy 2.5.5 and SciPy 1.18.1:
python -I tests/fixtures/cite/numbers.py
"""

import hashlib
import json
import struct
from pathlib import Path

import numpy as np
from scipy import ndimage

data = Path("docs-astro/public/measurements/v1/wood.wdf").read_bytes()
blocks = {}
start = 0
while start < len(data):
    tag, _, length = struct.unpack_from("<4sIQ", data, start)
    blocks[tag] = data[start + 16 : start + length]
    start += length
# 128 wave numbers, from high to low, and 56 rows of 75 spectra.
shift = np.frombuffer(blocks[b"XLST"], "<f4", offset=8).astype("f8")
stored = np.frombuffer(blocks[b"DATA"], "<f4").reshape(56, 75, 128)
samples = stored.astype("f8")


def between(low, high):
    return (shift >= low) & (shift <= high)


def height(peak, background):
    """The sum of a peak without the mean of its background in each channel."""
    inside = between(*peak)
    under = samples[:, :, between(*background)].mean(axis=2)
    return samples[:, :, inside].sum(axis=2) - under * inside.sum()


request = json.loads(Path("examples/verified-measurements/wood.json").read_text())
a, b = (
    height(
        (request[f"peak{side}"]["from"], request[f"peak{side}"]["to"]),
        (request[f"background{side}"]["from"], request[f"background{side}"]["to"]),
    )
    for side in "AB"
)
ratio = a[b != 0] / b[b != 0]
plane = samples[:, :, 27]
part = stored[20:24, 10:18, 27]
labels, count = ndimage.label(plane > 40, np.ones((3, 3)))
third = labels == 3
numbers = {
    "point": plane[28, 37],
    "part": {
        "mean": part.astype("f8").mean(),
        "minimum": float(part.min()),
        "maximum": float(part.max()),
        "sha256": hashlib.sha256(part.tobytes()).hexdigest(),
    },
    "ratio": {"mean": ratio.mean(), "valid": int(ratio.size), "at 16,21": a[21, 16] / b[21, 16]},
    "objects": {"count": count, "area of 3": int(third.sum()), "mean of 3": plane[third].mean()},
}
text = json.dumps(numbers, indent=2) + "\n"
Path("tests/fixtures/cite/numbers.json").write_text(text)
print(text)
