"""The same as make.py, for blocks that use a second image or several planes.

    python -I scripts/program-checks/combine.py [--inputs CORPUS]
    npx biome format --write tests/fixtures/program-checks

`--inputs` also writes the input files again. CORPUS is the folder with the materialized files of
the image corpus. `before.tif` and `after.tif` are cut from two Landsat 4 and 5 scenes of the U.S.
Geological Survey, which are in the public domain. The other files are generated.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

import numpy as np, rasterio
from rasterio.enums import Resampling
from rasterio.transform import from_origin
from rasterio.windows import Window

from make import OUT

SCENES = {'before': 'lt04-044034-19890727/*_SR_B4.TIF', 'after': 'lt05-044034-20091115/*_SR_B4.TIF'}


def write_inputs(corpus):
    # Two dates of one place, at the edge of both scenes. The windows overlap in part, and their odd
    # sizes give the smaller level a pixel that is not exactly twice as wide.
    windows = {'before': Window(5260, 680, 141, 111), 'after': Window(5230, 692, 151, 121)}
    for name, pattern in SCENES.items():
        with rasterio.open(next((corpus / 'geo/landsat').glob(pattern))) as f:
            data, transform = f.read(1, window=windows[name]), f.window_transform(windows[name])
        height, width = data.shape
        with rasterio.open(OUT / f'{name}.tif', 'w', driver='GTiff', width=width, height=height, count=1, dtype='uint16', nodata=0, crs='EPSG:32610',
                           transform=transform, compress='deflate', predictor=2, tiled=True, blockxsize=64, blockysize=64) as f:
            f.write(data, 1)
            f.build_overviews([2], Resampling.average)
    # Heights whose stated position is the middle of the first sample.
    with rasterio.open(OUT / 'point.tif', 'w', driver='GTiff', width=12, height=9, count=1, dtype='int16', nodata=-32768, crs='EPSG:4326',
                       transform=from_origin(37, -2, 1 / 1200, 1 / 1200)) as f:
        f.update_tags(AREA_OR_POINT='Point')
        f.write(np.arange(108, dtype='i2').reshape(9, 12), 1)


def main():
    if '--inputs' in sys.argv: write_inputs(Path(sys.argv[sys.argv.index('--inputs') + 1]))


main()
