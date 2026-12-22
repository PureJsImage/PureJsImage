"""Answer image programs with software that is not ours, and write one small JSON file per input.

    python -I scripts/program-checks/make.py [--inputs]
    npx biome format --write tests/fixtures/program-checks

Needs NumPy, SciPy, scikit-image, astropy, rasterio, Pillow and ffmpeg. CI never runs this file.
`--inputs` also writes the two generated input files again.

The rules follow docs/architecture/image-programs.md:
- Blur uses the default window of scikit-image: int(4 * sigma + 0.5) pixels, edges repeated.
- A missing sample stays missing. A window uses the samples that it has.
- Window sizes and positions count full-resolution pixels, also at a smaller level.
A check that needs these rules has `"rules": "programs"` and runs only on an engine that has them.

A check with `"defect": n` shows a known defect, row n in docs/architecture/image-programs-evidence.md.
Its test must fail until the defect is fixed. Remove it from KNOWN below when that is done.
"""
import hashlib, json, math, subprocess, sys
from pathlib import Path

import astropy, numpy as np, PIL, rasterio, scipy, skimage
from astropy.convolution import Gaussian2DKernel, convolve
from astropy.io import fits
from PIL import Image
from rasterio.enums import Resampling
from rasterio.transform import from_origin
from scipy import ndimage
from skimage import filters, measure

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'tests/fixtures/program-checks'
KNOWN = {('jpeg-photo', name): 2 for name in ('colors', 'gray-measure', 'bright-share')}


# Inputs that no real file in the repository covers.

def write_inputs():
    OUT.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(20261221)
    # A height model with holes: single samples, a wide strip, a corner and a whole edge.
    y, x = np.mgrid[0:180, 0:240].astype('f8')
    heights = 420 + 60 * np.sin(x / 23) * np.cos(y / 17) + 0.3 * x + rng.normal(0, 4, x.shape)
    heights = np.round(heights * 16) / 16
    holes = rng.random(x.shape) < 0.012
    holes[60:75, 90:200] = True
    holes[:20, :25] = True
    holes[:, 239] = True
    heights[holes] = -9999
    profile = dict(driver='GTiff', width=240, height=180, count=1, dtype='float32', nodata=-9999,
                   crs='EPSG:32610', transform=from_origin(500000, 4200000, 30, 30), compress='deflate', predictor=3, blockysize=32)
    with rasterio.open(OUT / 'holes.tif', 'w', **profile) as f:
        f.write(heights.astype('f4'), 1)
    # Round spots with a file that also stores the image at 1/2 and 1/4 of its size.
    y, x = np.mgrid[0:480, 0:640].astype('f8')
    spots = np.full(x.shape, 900.0)
    for _ in range(90):
        cx, cy, r = rng.uniform(0, 640), rng.uniform(0, 480), rng.uniform(4, 22)
        spots = np.maximum(spots, 900 + rng.uniform(1500, 9000) / (1 + np.exp((np.hypot(x - cx, y - cy) - r) * 0.9)))
    spots = (np.round(spots / 16) * 16).astype('u2')
    profile = dict(driver='GTiff', width=640, height=480, count=1, dtype='uint16', tiled=True, blockxsize=128, blockysize=128,
                   crs='EPSG:32610', transform=from_origin(500000, 4200000, 10, 10), compress='deflate', predictor=2)
    with rasterio.open(OUT / 'levels.tif', 'w', **profile) as f:
        f.write(spots, 1)
        f.build_overviews([2, 4], Resampling.average)
    # Colors with 16 bits, whose gray is almost never a whole number before it is rounded.
    y, x = np.mgrid[0:70, 0:90].astype('f8')
    colors = [30000 + 25000 * np.sin(x / a + c) * np.cos(y / b) + rng.normal(0, 300, x.shape) for c, (a, b) in enumerate([(11, 19), (17, 7), (23, 13)])]
    profile = dict(driver='GTiff', width=90, height=70, count=3, dtype='uint16', photometric='RGB', interleave='pixel', compress='deflate', predictor=2)
    with rasterio.open(OUT / 'colors.tif', 'w', **profile) as f:
        f.write(np.clip(np.round(colors), 0, 65535).astype('u2'))


# Readers. Each returns full-resolution samples as float64 with NaN for missing, and its name.

def pillow(path, open_):
    return np.asarray(Image.open(path)).astype('f8'), f'Pillow {PIL.__version__}'

def ffmpeg(path, shape):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(path), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-sws_flags', 'accurate_rnd+full_chroma_int+bitexact', '-'], check=True, capture_output=True).stdout
    version = subprocess.run(['ffmpeg', '-version'], check=True, capture_output=True, text=True).stdout.split()[2]
    return np.frombuffer(raw, 'u1').reshape(shape).astype('f8'), f'ffmpeg {version}'

def fits_image(path, open_):
    with fits.open(path) as f:
        return np.array(f[0].data, 'f8'), f'astropy {astropy.__version__}'

def gsf(path, open_):
    # Gwyddion Simple Field: text lines, 1 to 4 zero bytes up to a multiple of 4, then float32.
    data = path.read_bytes()
    text = data[:data.index(b'\0')]
    size = {k.strip(): v.strip() for k, v in (line.split('=', 1) for line in text.decode().splitlines() if '=' in line)}
    width, height = int(size['XRes']), int(size['YRes'])
    start = len(text) + 4 - len(text) % 4
    return np.frombuffer(data, '<f4', width * height, start).reshape(height, width).astype('f8'), f'NumPy {np.__version__}, by the format description'

def raster(path, open_):
    level = open_.get('level', 0)
    with rasterio.open(path, **({'overview_level': level - 1} if level else {})) as f:
        a, missing = f.read(1).astype('f8'), f.nodata
        return np.where(a == missing, np.nan, a) if missing is not None else a, f'rasterio {rasterio.__version__} with GDAL {rasterio.__gdal_version__}'


def bands(path, open_):
    with rasterio.open(path) as f:
        return np.moveaxis(f.read(), 0, -1).astype('f8'), f'rasterio {rasterio.__version__} with GDAL {rasterio.__gdal_version__}'


# Steps. `Plane` keeps where its first pixel lies in the source and how many source pixels one covers.

class Plane:
    def __init__(self, a, scale=1, x=0, y=0, whole=True):
        self.a, self.scale, self.x, self.y, self.whole = a, scale, x, y, whole
    def like(self, a):
        return Plane(a, self.scale, self.x, self.y, self.whole)

def gray(p, integers):
    if p.a.ndim == 2: return p
    v = (2126 * p.a[..., 0] + 7152 * p.a[..., 1] + 722 * p.a[..., 2]) / 10000
    return p.like(np.floor(v + .5) if integers else v)

def blur(a, sigma):
    """A Gaussian over the samples present. astropy must agree, because it has its own loop for holes."""
    have = np.isfinite(a)
    smooth = lambda v: filters.gaussian(v, sigma, mode='nearest', truncate=4.0, preserve_range=True)
    result = np.where(have, smooth(np.where(have, a, 0.0)) / np.maximum(smooth(have.astype('f8')), 1e-300), np.nan)
    side = 2 * int(4 * sigma + .5) + 1
    kernel = Gaussian2DKernel(sigma, x_size=side, y_size=side)
    other = convolve(a, kernel, boundary='extend', nan_treatment='interpolate', preserve_nan=True, normalize_kernel=True)
    assert np.allclose(result, other, rtol=1e-9, atol=1e-9 * np.nanmax(np.abs(a)), equal_nan=True), sigma
    return result

def between(a, percent):
    """A threshold in the widest gap between samples near a percentile, so that rounding cannot move a pixel across it."""
    u = np.unique(a[np.isfinite(a)]); i = np.searchsorted(u, np.nanpercentile(a, percent))
    n = max(2, min(200, len(u) // 50)); near = u[max(0, i - n):i + n]; k = int(np.argmax(np.diff(near)))
    return float((near[k] + near[k + 1]) / 2)

def crop(p, x, y, width, height):
    s = p.scale; left, top = x // s - p.x, y // s - p.y
    right, bottom = math.ceil((x + width) / s) - p.x, math.ceil((y + height) / s) - p.y
    return Plane(p.a[top:bottom, left:right], s, p.x + left, p.y + top, False)

def run(p, steps, integers):
    for step in steps:
        (name, v), = step.items()
        if name == 'region': p = crop(p, **v)
        elif name == 'gray': p = gray(p, integers)
        elif name == 'blur': p = p.like(blur(gray(p, integers).a, v['sigma'] / p.scale))
        elif name == 'threshold':
            a = gray(p, integers).a
            p = p.like((a > v['above'] if 'above' in v else a < v['below']).astype('f8'))
        elif name == 'statistics':
            a = p.a[..., v['component']] if 'component' in v else gray(p, integers).a
            g = a[np.isfinite(a)]
            row = dict(count=a.size, finiteCount=g.size, minimum=g.min(), maximum=g.max(), mean=g.mean(), populationStandardDeviation=g.std())
            return {'rowCount': 1, 'columns': list(row), 'rows': [[float(n) for n in row.values()]]}
        elif name == 'objects': return table(p, 2 if v.get('connectivity', 8) == 8 else 1)
    return pixels(p.a)

def table(p, connectivity):
    # The library measures centers from the corner of a pixel. scikit-image measures from its middle.
    labels = measure.label(p.a, connectivity=connectivity); s = p.scale
    t = measure.regionprops_table(labels, properties=('area', 'bbox', 'centroid'))
    top, left, bottom, right = (t[f'bbox-{i}'] for i in range(4))
    order = np.lexsort((left, top, -t['area']))[:4]
    rows = [[int((left[i] + p.x) * s), int((top[i] + p.y) * s), int((right[i] - left[i]) * s), int((bottom[i] - top[i]) * s), float(t['area'][i]) * s * s,
             float((t['centroid-1'][i] + .5 + p.x) * s), float((t['centroid-0'][i] + .5 + p.y) * s)] for i in order]
    return {'rowCount': int(labels.max()), 'totalArea': float((p.a > 0).sum()) * s * s,
            'columns': ['x', 'y', 'width', 'height', 'area', 'centroidX', 'centroidY'], 'rows': rows}

def pixels(a):
    h, w = a.shape[:2]; b = a.reshape(h, w, -1); part = lambda n: np.arange(n) * 4 // n
    present = np.isfinite(b)
    grid = lambda v: ndimage.sum_labels(v, (part(h)[:, None] * 4 + part(w)[None, :]), range(16))
    count, total = grid(present.sum(2)), grid(np.where(present, b, 0).sum(2))
    at = [(0, 0), (w - 1, 0), (w // 2, h // 2), (w // 3, h - 1), (w - 1, h - 1)]
    return {'width': w, 'height': h, 'components': b.shape[2],
            'points': [{'at': [x, y], 'values': [float(v) if np.isfinite(v) else None for v in b[y, x]]} for x, y in at],
            'parts': [[int(n), float(s)] for n, s in zip(count, total)]}


# Programs. A function of the full-resolution plane, because thresholds come from the samples.

def jpeg_photo(p):
    g = gray(p, True).a
    return [
        ('colors', {}, []),
        ('gray-measure', {}, [{'statistics': {}}]),
        ('bright-share', {}, [{'threshold': {'above': between(g, 80)}}, {'statistics': {}}]),
    ]

def png_screenshot(p):
    g = gray(p, True).a
    box = {'x': 211, 'y': 130, 'width': 401, 'height': 257}
    return [
        ('gray-crop', {}, [{'region': box}, {'gray': {}}]),
        ('blue-measure', {}, [{'statistics': {'component': 2}}]),
        ('count-by-sides', {}, [{'threshold': {'above': between(g, 97)}}, {'objects': {'connectivity': 4}}]),
        ('crop-blur', {}, [{'region': box}, {'blur': {'sigma': 1.7}}]),
        ('smooth-count', {}, [{'blur': {'sigma': 2}}, {'threshold': {'above': between(blur(g, 2), 95)}}, {'objects': {}}]),
    ]

def fits_galaxy(p):
    box = {'x': 77, 'y': 80, 'width': 192, 'height': 160}
    return [
        ('measure', {}, [{'statistics': {}}]),
        ('count', {}, [{'threshold': {'above': between(p.a, 97)}}, {'objects': {}}]),
        ('blur-short', {}, [{'blur': {'sigma': 1.6}}]),
        ('blur-long', {}, [{'blur': {'sigma': 11}}]),
        ('dark-share', {}, [{'region': box}, {'blur': {'sigma': 3}}, {'threshold': {'below': between(blur(p.a, 3), 40)}}, {'statistics': {}}]),
    ]

def gsf_heights(p):
    box = {'x': 40, 'y': 33, 'width': 187, 'height': 201}
    return [
        ('crop', {}, [{'region': box}]),
        ('low-count', {}, [{'region': box}, {'threshold': {'below': between(p.a, 20)}}, {'objects': {}}]),
        ('crop-blur', {}, [{'region': box}, {'blur': {'sigma': 0.5}}]),
    ]

def tiff_holes(p):
    return [
        ('samples', {}, []),
        ('measure', {}, [{'statistics': {}}]),
        ('low-count', {}, [{'threshold': {'below': between(p.a, 30)}}, {'objects': {}}]),
        ('blur', {}, [{'blur': {'sigma': 3}}]),
        ('smooth-count', {}, [{'blur': {'sigma': 1.5}}, {'threshold': {'above': between(blur(p.a, 1.5), 85)}}, {'objects': {}}]),
    ]

def tiff_levels(p):
    box = {'x': 100, 'y': 60, 'width': 360, 'height': 240}
    half = p.a.reshape(240, 2, 320, 2).mean((1, 3))
    return [
        ('half-size', {'level': 1}, [{'region': box}]),
        ('half-size-count', {'level': 1}, [{'threshold': {'above': between(half, 80)}}, {'objects': {}}]),
        ('half-size-blur', {'level': 1}, [{'blur': {'sigma': 6}}]),
        ('half-size-open-region', {'level': 1, 'region': box}, [{'blur': {'sigma': 3}}, {'threshold': {'above': between(blur(half, 1.5), 80)}}, {'objects': {}}]),
    ]

def tiff_colors(p):
    return [
        ('gray', {}, [{'gray': {}}]),
        ('green-measure', {}, [{'region': {'x': 13, 'y': 8, 'width': 51, 'height': 40}}, {'statistics': {'component': 1}}]),
        ('gray-count', {}, [{'threshold': {'above': between(gray(p, True).a, 70)}}, {'objects': {}}]),
    ]

SITE = 'docs-astro/public/'
FILES = [
    ('jpeg-photo', SITE + 'assets/readme/hubble-nebula.jpg', pillow, jpeg_photo, True),
    ('png-screenshot', SITE + 'assets/4d-stem-explorer.png', pillow, png_screenshot, True),
    ('fits-galaxy', SITE + 'fixtures/astronomy/m51-f814w.fits', fits_image, fits_galaxy, False),
    ('gsf-heights', SITE + 'demo-data/scientific/hela/hela-z.gsf', gsf, gsf_heights, False),
    ('tiff-holes', 'tests/fixtures/program-checks/holes.tif', raster, tiff_holes, False),
    ('tiff-colors', 'tests/fixtures/program-checks/colors.tif', bands, tiff_colors, True),
    ('tiff-levels', 'tests/fixtures/program-checks/levels.tif', raster, tiff_levels, True),
]

def new_rules(steps, open_, holes):
    """True when `src/blocks` before image programs answers differently, or does not say which samples are missing."""
    return any('blur' in s for s in steps) or ('level' in open_ and 'region' in open_) or (holes and not steps)

def tolerance(steps, expect, largest, lossy):
    if lossy:
        # Two JPEG decoders round differently, but neither may be darker or brighter on average.
        value = {'points': 3, 'threshold': 0.002}.get('points' if 'points' in expect else next(iter(steps[0])), 0.05)
        return {'value': value, 'mean': 0.05, 'share': 0}
    if 'totalArea' in expect: value = 1e-6 # Centers, in pixels. The rest is whole numbers.
    elif 'columns' in expect: value = 1e-9 * largest
    else: value = 2e-6 * largest if any('blur' in s for s in steps) else 0 # A blur may round to float32.
    return {'value': value, 'mean': value, 'share': 0}

def main():
    if '--inputs' in sys.argv: write_inputs()
    total = 0; count = 0
    for name, path, read, programs, integers in FILES:
        data = (ROOT / path).read_bytes()
        full, reader = read(ROOT / path, {})
        by = {'reader': reader, 'steps': f'SciPy {scipy.__version__}, scikit-image {skimage.__version__}, astropy {astropy.__version__}', 'script': 'scripts/program-checks/make.py'}
        lossy = path.endswith('.jpg')
        if lossy:
            # One decoder can be wrong. Two must agree on average before the answer counts.
            other, by['secondReader'] = ffmpeg(ROOT / path, full.shape)
            by['secondReaderMean'] = round(float((other - full).mean()), 4)
            assert abs(by['secondReaderMean']) < 0.05, by
        checks = []
        for title, open_, steps in programs(Plane(full)):
            level = open_.get('level', 0)
            p = Plane(read(ROOT / path, open_)[0] if level else full, 2 ** level)
            if 'region' in open_: p = crop(p, **open_['region'])
            expect = run(p, steps, integers)
            check = {'name': title}
            if new_rules(steps, open_, np.isnan(full).any()): check['rules'] = 'programs'
            if (name, title) in KNOWN: check['defect'] = KNOWN[name, title]
            checks.append({**check, 'open': open_, 'steps': steps, 'expect': expect, 'tolerance': tolerance(steps, expect, float(np.nanmax(np.abs(full))), lossy)})
        out = {'schemaVersion': 1, 'input': {'path': path, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}, 'answeredBy': by, 'checks': checks}
        text = json.dumps(out, allow_nan=False)
        (OUT / f'{name}.check.json').write_text(text + '\n')
        total += len(text); count += len(checks)
        print(name, full.shape, len(checks), 'checks', by)
    print(count, 'checks', total, 'bytes')

if __name__ == '__main__': main()
