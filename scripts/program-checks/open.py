"""Open the outputs of the conversion matrix in other programs. Run by hand, never in CI.

    node scripts/conversions.ts --save FOLDER
    python -I scripts/program-checks/open.py FOLDER

Every file must open in two programs that share no decoder with us (NPY in NumPy). Files that keep
values must hold the source samples exactly. Pictures of a photo must be close to the source on
average. A case with a known defect only has to open.
Needs NumPy, Pillow, tifffile, imagecodecs and rasterio.
"""

import json
import sys
import warnings
from pathlib import Path

import imagecodecs
import numpy as np
import rasterio
import tifffile
from PIL import Image

warnings.filterwarnings("ignore", category=rasterio.errors.NotGeoreferencedWarning)
folder = Path(sys.argv[1])


def pillow(path):
    with Image.open(path) as image:
        # An indexed image and gray with alpha compare best as plain colors.
        return np.asarray(image.convert("RGBA") if image.mode in ("P", "LA", "PA") else image)


def with_rasterio(path):
    with rasterio.open(path) as image:
        return np.moveaxis(image.read(), 0, -1)


def first_frame(array):
    return array[0] if array.ndim == 4 else array


codecs = {
    "png": imagecodecs.png_decode,
    "jpeg": imagecodecs.jpeg_decode,
    "webp": imagecodecs.webp_decode,
    "avif": imagecodecs.avif_decode,
    "gif": imagecodecs.gif_decode,
}


def readers(output):
    if output == "npy":
        return {"numpy": np.load}
    if output in ("tiff", "cog"):
        return {"tifffile": tifffile.imread, "rasterio": with_rasterio}
    return {
        "pillow": pillow,
        "imagecodecs": lambda path: first_frame(codecs[output](path.read_bytes())),
    }


def plane(array):
    """Rows, columns and channels."""
    return array[..., None] if array.ndim == 2 else array


def compare(item, got):
    if item["known"]:
        return None
    want = plane(np.load(folder / item["source"]))
    if want.shape[0] != got.shape[0] or want.shape[1] != got.shape[1]:
        return f"size {got.shape[1]} x {got.shape[0]}, expected {want.shape[1]} x {want.shape[0]}"
    if item["output"] in ("npy", "tiff", "cog"):
        if got.shape != want.shape:
            return f"{got.shape[2]} channels, expected {want.shape[2]}"
        same = np.array_equal(got, want.astype(got.dtype), equal_nan=got.dtype.kind == "f")
        return None if same else "the samples differ"
    # Measurements were shown with a range that this script does not know. Alpha changes colors.
    if not item["photo"] or item["channels"] in (2, 4):
        return None
    full = 65535 if got.dtype == np.uint16 else 255
    channels = min(3, got.shape[2])
    shown = want[..., :channels] / (65535 if item["type"] == "uint16" else 255) * 255
    bias = float(np.mean(got[..., :channels] / full * 255 - shown))
    return None if abs(bias) <= 2 else f"the mean signed difference is {bias:.3f}"


failed = 0
opened = 0
for item in json.loads((folder / "manifest.json").read_text()):
    for name, read in readers(item["output"]).items():
        try:
            problem = compare(item, plane(read(folder / item["file"])))
        except Exception as error:  # Any error of a decoder is a finding.
            problem = f"{type(error).__name__}: {error}"
        opened += 1
        if problem:
            failed += 1
            print(f"FAIL {item['file']} in {name}: {problem}")
print(f"{opened} reads of {len(set(p.name for p in folder.iterdir()))} files, {failed} failed")
sys.exit(1 if failed else 0)
