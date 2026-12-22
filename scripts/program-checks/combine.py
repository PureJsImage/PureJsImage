"""The same as make.py, for blocks that use a second image or several planes.

    python -I scripts/program-checks/combine.py [--inputs CORPUS]
    npx biome format --write tests/fixtures/program-checks

`--inputs` also writes the input files again. CORPUS is the folder with the materialized files of
the image corpus. `before.tif` and `after.tif` are cut from two Landsat 4 and 5 scenes of the U.S.
Geological Survey, which are in the public domain. The other files are generated.
"""
import hashlib, json, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

import numpy as np, rasterio, tifffile
from PIL import Image
from scipy import ndimage
from skimage import measure
from skimage.metrics import structural_similarity
from rasterio.enums import Resampling
from rasterio.transform import from_origin
from rasterio.warp import reproject
from rasterio.windows import Window

from make import OUT, ROOT, Plane, bands, between, blur, gray, pixels, raster

HERE = 'tests/fixtures/program-checks/'

CHANGES = [(10, 8, 30, 12), (60, 40, 21, 17), (90, 5, 1, 1)]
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
    # Round cells at different depths. The second channel is brighter in some of them.
    random = np.random.default_rng(7); z, y, x = np.mgrid[:5, :48, :64]
    cells = [(3, 9, 12, 6), (1, 12, 40, 7), (2, 34, 20, 8), (4, 36, 50, 6), (0, 28, 37, 4)]
    shape = lambda dz, dy, dx, r: np.clip(1.5 - np.sqrt(((x - dx) ** 2 + (y - dy) ** 2) / r ** 2 + ((z - dz) / 2) ** 2), 0, 1)
    marks = sum(shape(*cell) for cell in cells) * 9000; other = sum(shape(*cell) * i for i, cell in enumerate(cells, 1)) * 2500
    stack = np.stack([marks, other]) + random.poisson(300, (2, *z.shape)) // 8 * 8
    tifffile.imwrite(OUT / 'stack.tif', stack.astype('u2'), ome=True, metadata={'axes': 'CZYX', 'PhysicalSizeX': .5, 'PhysicalSizeY': .5, 'PhysicalSizeXUnit': 'µm', 'PhysicalSizeYUnit': 'µm', 'UUID': '00000000-0000-0000-0000-000000000001'},
                     tile=(32, 32), compression='zlib', predictor=True, software='combine.py')
    # The same cells as somebody would draw them. One is missing, and one was drawn that is not there.
    drawn = np.zeros((48, 64), 'u1')
    for i, (_, dy, dx, r) in enumerate([*cells[:4], (0, 10, 58, 4)], 1): drawn[(x[0] - dx) ** 2 + (y[0] - dy) ** 2 < (r + 1) ** 2] = 10 * i
    tifffile.imwrite(OUT / 'cells.tif', drawn, compression='zlib', software='combine.py')
    # Two pictures of a page. Three parts of the second one changed, one of them by a single pixel.
    before = np.stack([(np.mgrid[:72, :96][i % 2] * (i + 2) + random.integers(0, 9, (72, 96))) % 256 for i in range(3)], 2).astype('u1'); after = before.copy()
    for left, top, width, height in CHANGES: after[top:top + height, left:left + width] = 255 - after[top:top + height, left:left + width]
    for name, picture in (('page-before', before), ('page-after', after)): Image.fromarray(picture).save(OUT / f'{name}.png')


# Images. A plane of samples as float64 with NaN for missing, and the corner of its first pixel.

def scene(name, level=0):
    """One date, and where it starts in pixels of its level. GDAL gives the corner of the first pixel."""
    path = OUT / f'{name}.tif'
    a = raster(path, {'level': level})[0]
    with rasterio.open(path) as f: return a, f.transform.c / 30 / 2 ** level, -f.transform.f / 30 / 2 ** level

def common(first, second):
    """The part that two scenes share."""
    (a, ax, ay), (b, bx, by) = first, second
    left, top = max(ax, bx), max(ay, by)
    right, bottom = min(ax + a.shape[1], bx + b.shape[1]), min(ay + a.shape[0], by + b.shape[0])
    assert all(v == int(v) for v in (left - ax, top - ay, left - bx, top - by))
    cut = lambda v, x, y: v[int(top - y):int(bottom - y), int(left - x):int(right - x)]
    return cut(a, ax, ay), cut(b, bx, by)


# Checks: name, open, steps, answer, and optionally other files, or how far a number may be off.

def program(name, open_, steps, answer, inputs={}, value=0):
    expect = answer if isinstance(answer, dict) else pixels(answer)
    # The order in which samples are added changes the last digits of a mean, so only samples are exact.
    largest = 0 if isinstance(answer, dict) else float(np.nanmax(np.abs(answer[np.isfinite(answer)])))
    files = {'inputs': {key: HERE + path for key, path in inputs.items()}} if inputs else {}
    return {'name': name, 'rules': 'programs', 'open': open_, **files, 'steps': steps, 'expect': expect,
            'tolerance': {'value': value, 'mean': value + 1e-12 * largest, 'share': 0}}

def rows(names, values, count=None):
    return {'rowCount': count or len(values), 'columns': names, 'rows': [[float(v) for v in row] for row in values]}

def overlap(mine, right):
    """Objects of two label images that share more than half of their pixels."""
    joint = np.zeros((mine.max() + 1, right.max() + 1)); np.add.at(joint, (mine.ravel(), right.ravel()), 1)
    share = joint / (joint.sum(1)[:, None] + joint.sum(0)[None] - joint); share = share[1:, 1:]
    size = lambda labels: len(np.unique(labels)) - 1
    matched = int((share > .5).sum()); return [size(mine), matched, size(right) - matched, size(mine) - matched, 2 * matched / (size(mine) + size(right))]

def two_dates():
    before = {'before': 'before.tif'}
    difference = [{'calculate': {'formula': 'image - before', 'with': {'before': {'open': {'file': 'before'}}}}}]
    a, b = common(scene('after'), scene('before'))
    bright = between(b, 60); apart = np.abs(a - b); assert not (apart == 0).any()
    # Nearly everything changed, so the one changed rectangle is the whole image. Pixels that no date has count in neither row.
    top, left = (int(v.min()) for v in np.nonzero(np.isfinite(a) | np.isfinite(b))); assert np.isnan(apart).any()
    changed = [left, top, a.shape[1] - left, a.shape[0] - top, 1, np.nanmean(apart), np.nanmax(apart)]
    return [
        program('bright-before', {}, [{'mask': {'with': {'open': {'file': 'before'}, 'steps': [{'threshold': {'above': bright}}]}}}], np.where(b > bright, a, np.nan), before),
        program('changed-dates', {}, [{'compare': {'with': {'open': {'file': 'before'}}}}], rows(['x', 'y', 'width', 'height', 'different', 'mean', 'largest'], [changed, changed]), before, value=1e-8),
        program('change', {}, difference, a - b, before),
        program('ratio', {}, [{'calculate': {'formula': 'image / before', 'with': {'before': {'open': {'file': 'before'}}}}}], a / b, before),
        program('index', {}, [{'calculate': {'formula': '(image - before) / (image + before)', 'with': {'before': {'open': {'file': 'before'}}}}}], (a - b) / (a + b), before),
    ]

def grids():
    """One date on the pixels of the other, where the positions do not fit or the pixels have other sizes."""
    def onto(name, level, onto_level, label=None):
        # The 71 pixels of the smaller level cover all 141 pixels, so each is 1.986 pixels wide.
        def read(name, level):
            with rasterio.open(OUT / f'{name}.tif', **({'overview_level': 0} if level else {})) as f: return f.read(1).astype('f8'), f.transform, f.crs
        a, t, crs = read(name, level); b, grid, _ = read('before', onto_level); shape = b.shape
        a[a == 0] = np.nan
        source = np.where(np.isnan(a), -1, a) if label is None else (a > label).astype('f8')
        out = np.zeros(shape)
        wider = min(1, t.a / grid.a), min(1, t.e / grid.e)
        reproject(source, out, src_transform=t, src_crs=crs, dst_transform=grid, dst_crs=crs, src_nodata=-1 if label is None else None, dst_nodata=np.nan if label is None else None,
                  resampling=Resampling.bilinear if label is None else Resampling.nearest, XSCALE=wider[0], YSCALE=wider[1])
        return out
    match = lambda level: {'match': {'with': {'open': {'file': 'before', 'level': level}}}}
    before, bright = {'before': 'before.tif'}, between(scene('after')[0], 70)
    smaller = scene('before', 1)[0]
    change = lambda level: {'calculate': {'formula': 'image - before', 'with': {'before': {'open': {'file': 'before', 'level': level}}}}}
    return [
        program('larger-pixels', {}, [match(1)], onto('after', 0, 1), before, value=2e-3),
        program('smaller-pixels', {'level': 1}, [match(0)], onto('after', 1, 0), before, value=2e-3),
        program('mask-larger-pixels', {}, [{'threshold': {'above': bright}}, match(1)], onto('after', 0, 1, bright), before),
        program('change-after-match', {}, [match(1), change(1)], onto('after', 0, 1) - smaller, before, value=2e-3),
        # The widths 151 and 141 give pixels of 59.61 and 59.58 m, so the smaller levels need match too.
        program('change-half-size', {'level': 1}, [match(1), change(1)], onto('after', 1, 1) - smaller, before, value=2e-3),
    ]

def colors():
    a = bands(OUT / 'colors.tif', {})[0]; g = gray(Plane(a), True).a[..., None]
    level = between(g, 40)
    return [
        program('dark-part', {}, [{'mask': {'with': {'steps': [{'threshold': {'below': level}}]}}}], np.where(g < level, a, np.nan)),
        program('share-of-gray', {}, [{'calculate': {'formula': 'min(image, 40000) / (g + 1) * -2e-1', 'with': {'g': {'steps': [{'gray': {}}]}}}}], np.minimum(a, 40000) / (g + 1) * -.2),
    ]

def holes():
    a = raster(OUT / 'holes.tif', {})[0]
    # A missing sample to the power of 0 is still missing.
    some = np.where(np.isfinite(a), np.sqrt(np.abs(a - 450)) + 1, np.nan)
    return [
        program('high-part', {}, [{'mask': {'with': {'steps': [{'threshold': {'above': 450.03}}]}}}], np.where(a > 450.03, a, np.nan)),
        program('functions', {}, [{'calculate': {'formula': 'sqrt(abs(image - 450)) + pow(image, 0)'}}], some),
        program('logarithm', {}, [{'calculate': {'formula': 'log(image) * exp(-image / 1e3)'}}], np.log(a) * np.exp(-a / 1e3), value=1e-15 * 8),
    ]

def stack():
    a = tifffile.imread(OUT / 'stack.tif').astype('f8')
    planes = lambda channel: {'at': {'channel': channel, 'z': 'all'}}
    project = lambda method: {'project': {'axis': 'z', 'method': method}}
    make = lambda name, method, answer: program(name, planes(0), [project(method)], answer)
    marks, other = a.max(1); smooth = blur(marks, 1); level = between(smooth, 80)
    labels = measure.label(smooth > level, connectivity=2)
    t = measure.regionprops_table(labels, properties=('bbox', 'area')); x, y, right, bottom = (t[f'bbox-{i}'] for i in (1, 0, 3, 2))
    bright = zip(x, y, right - x, bottom - y, t['area'], *(f(other, labels, np.arange(1, len(x) + 1)) for f in (ndimage.mean, ndimage.minimum, ndimage.maximum)))
    find = [project('maximum'), {'blur': {'sigma': 1}}, {'threshold': {'above': level}}]
    drawn = tifffile.imread(OUT / 'cells.tif')
    second = {'open': {'channel': 1}, 'steps': [project('maximum')]}
    return [
        make('maximum-over-depth', 'maximum', a[0].max(0)), make('minimum-over-depth', 'minimum', a[0].min(0)), make('mean-over-depth', 'mean', a[0].mean(0)),
        program('brightness-inside-objects', planes(0), [*find, {'objects': {'measure': second}}], rows(['x', 'y', 'width', 'height', 'area', 'mean', 'minimum', 'maximum'], list(bright)), value=1e-8),
        # The drawn cells state no pixel size, so match says that both images show the same place.
        program('objects-against-drawn-ones', planes(0), [*find, {'objects': {}}, *({block: {'with': {'open': {'file': 'drawn', 'kind': 'labels'}}}} for block in ('match', 'compare'))],
                rows(['objects', 'matched', 'missed', 'extra', 'f1'], [overlap(labels, drawn)]), {'drawn': 'cells.tif'}, value=1e-15),
    ]

def page():
    a, b = (np.asarray(Image.open(OUT / f'page-{name}.png')).astype('f8') for name in ('after', 'before')); d = np.abs(a - b)
    part = lambda x, y, width, height: [x, y, width, height, (d[y:y + height, x:x + width].max(2) > 0).mean(), d[y:y + height, x:x + width].mean(), d[y:y + height, x:x + width].max()]
    compare = lambda **open_: {'compare': {'with': {'open': {'file': 'before', **open_}}}}
    before, equal = {'before': 'page-before.png'}, {'x': 0, 'y': 30, 'width': 50, 'height': 42}
    return [
        program('changed-parts', {}, [compare()], rows(['x', 'y', 'width', 'height', 'different', 'mean', 'largest'], [part(0, 0, 96, 72), *(part(*change) for change in CHANGES)]), before, value=1e-10),
        program('similarity', {}, [compare()], rows(['similarity'], [[structural_similarity(a, b, data_range=255, channel_axis=2)]], 4), before, value=1e-10),
        program('equal-part', {}, [{'region': equal}, compare(region=equal)], rows(['different', 'mean', 'largest', 'similarity'], [[0, 0, 0, 1]]), before),
    ]

FILES = [('two-dates', 'after.tif', two_dates), ('second-grid', 'after.tif', grids), ('planes', 'stack.tif', stack), ('page', 'page-after.png', page), ('second-colors', 'colors.tif', colors), ('second-holes', 'holes.tif', holes)]


def main():
    if '--inputs' in sys.argv: write_inputs(Path(sys.argv[sys.argv.index('--inputs') + 1]))
    by = {'reader': f'rasterio {rasterio.__version__} with GDAL {rasterio.__gdal_version__}', 'steps': f'NumPy {np.__version__}', 'script': 'scripts/program-checks/combine.py'}
    for name, path, checks in FILES:
        data = (OUT / path).read_bytes()
        out = {'schemaVersion': 1, 'input': {'path': HERE + path, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}, 'answeredBy': by, 'checks': checks()}
        (OUT / f'{name}.check.json').write_text(json.dumps(out, allow_nan=False) + '\n')
        print(name, len(out['checks']), 'checks')


if __name__ == '__main__': main()
