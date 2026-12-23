"""Write a map with smaller copies of a size that is no whole part of the full one.

rasterio.json holds what rasterio says about each copy: its size, its transform, and the middle of the
bright rectangle in map coordinates.
"""

import json
from pathlib import Path

import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.transform import from_origin
from scipy.ndimage import center_of_mass

path = Path(__file__).parent / "odd.tif"
values = np.zeros((197, 241), np.uint16)
values[120:184, 168:232] = 5000
profile = dict(driver="GTiff", width=241, height=197, count=1, dtype="uint16", crs="EPSG:32610")
tiles = dict(tiled=True, blockxsize=64, blockysize=64, compress="deflate")
with rasterio.open(path, "w", transform=from_origin(500000, 4200000, 30, 30), **profile, **tiles) as file:
    file.write(values, 1)
with rasterio.open(path, "r+") as file:
    file.build_overviews([2, 4, 8], Resampling.nearest)

levels = []
for level in range(4):
    with rasterio.open(path, **({"overview_level": level - 1} if level else {})) as file:
        row, column = center_of_mass(file.read(1) > 0)
        levels.append(
            {
                "size": [file.width, file.height],
                "transform": list(file.transform)[:6],
                "middle": list(file.transform * (column + 0.5, row + 0.5)),
            }
        )
(path.parent / "rasterio.json").write_text(json.dumps(levels, indent=2) + "\n")
