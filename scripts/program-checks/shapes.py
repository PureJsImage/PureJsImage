"""Answers for the blocks that find and separate objects. See make.py for the rules and the format.

    python -I scripts/program-checks/shapes.py [block ...]
    npx biome format --write tests/fixtures/program-checks

Each block states its rule for missing samples and for the edge of the image in its block.ts.
"""
import hashlib, json, sys, warnings
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).parent))
import numpy as np, scipy, skimage

# A window without samples gives NaN, which is the right answer here.
warnings.filterwarnings('ignore', 'All-NaN')
from scipy import ndimage, stats
from skimage import filters, measure, morphology as shapes, segmentation

from make import OUT, ROOT, Plane, blur, crop, fits_image, gray, gsf, pillow, pixels, raster, table


def level(a, integers, rule, below):
    """A number stays. 'otsu' and 'li' belong to the darker group, and { deviations } counts from the median."""
    if isinstance(rule, (int, float)): return rule
    v = a[np.isfinite(a)]
    if rule == 'li': return filters.threshold_li(v.astype('i4') if integers else v)
    away = rule['deviations'] * stats.median_abs_deviation(v, scale='normal')
    return np.median(v) - away if below else np.median(v) + away

def threshold(p, integers, above=None, below=None):
    a = p.a; mark = np.isfinite(a)
    if above is not None: mark &= a > level(a, integers, above, False)
    if below is not None:
        value = level(a, integers, below, True)
        # The darker group includes the level itself.
        mark &= a <= value if below == 'li' else a < value
    return p.like(mark.astype('f8'))

def median(a, radius, scale):
    """The median of the present samples of each square. Samples outside the image do not count."""
    r = max(1, round(radius / scale)); size = 2 * r + 1
    around = np.lib.stride_tricks.sliding_window_view(np.pad(a, r, constant_values=np.nan), (size, size))
    m = np.stack([np.nanpercentile(row.reshape(len(row), -1), 50, axis=1) for row in around])
    return np.where(np.isnan(a), np.nan, m).astype('f4').astype('f8')

def morphology(a, operation, radius, scale):
    """Pixels outside the image count neither as marked nor as background."""
    r = max(1, radius / scale); n = int(r)
    y, x = np.mgrid[-n:n + 1, -n:n + 1]; disc = x * x + y * y <= r * r
    grow = lambda m: ndimage.binary_dilation(m, disc)
    shrink = lambda m: ndimage.binary_erosion(m, disc, border_value=1)
    m = a > 0
    for f in {'dilate': [grow], 'erode': [shrink], 'open': [shrink, grow], 'close': [grow, shrink]}[operation]: m = f(m)
    return m.astype('f8')

def cells(length, size): return max(1, min(length, int(np.floor(length / size + 0.5))))

def mesh(a, size, percentile):
    """A percentile of each cell, the median of 3 by 3 cells, and straight lines between their middles."""
    h, w = a.shape; rows, columns = cells(h, size), cells(w, size)
    top = [i * h // rows for i in range(rows + 1)]; left = [i * w // columns for i in range(columns + 1)]
    m = np.array([[np.nanpercentile(a[top[j]:top[j + 1], left[i]:left[i + 1]], percentile) for i in range(columns)] for j in range(rows)])
    near = lambda m: np.lib.stride_tricks.sliding_window_view(np.pad(m, 1, constant_values=np.nan), (3, 3)).reshape(rows, columns, 9)
    m = np.nanmedian(near(m), axis=2)
    while np.isnan(m).any(): m = np.where(np.isnan(m), np.nanmean(near(m), axis=2), m)
    at = lambda n, count: np.clip((np.arange(n) + 0.5) / n * count - 0.5, 0, count - 1)
    return ndimage.map_coordinates(m, np.meshgrid(at(h, rows), at(w, columns), indexing='ij'), order=1)

def surface(a, order):
    h, w = a.shape; y, x = np.mgrid[0:h, 0:w]; x, y = (2 * x + 1) / w - 1, (2 * y + 1) / h - 1
    terms = np.stack([x ** i * y ** j for j in range(order + 1) for i in range(order + 1 - j)], -1)
    have = np.isfinite(a); mean = a[have].mean()
    return terms @ np.linalg.lstsq(terms[have], a[have] - mean, rcond=None)[0] + mean

def fill_holes(a, max_area, scale):
    m = a > 0; holes = ndimage.binary_fill_holes(m) & ~m
    labels, _ = ndimage.label(holes)
    area = np.bincount(labels.ravel()) * scale ** 2
    return (m | (holes & (area <= max_area)[labels])).astype('f8')

def split(a, depth, scale):
    """Peaks of the distance to the background that stand `depth` above the way to a higher one, and a watershed."""
    m = a > 0; near = np.ones((3, 3)); d = ndimage.distance_transform_edt(m)
    # A low background keeps an object that is flatter than `depth` apart from the others.
    low = np.where(m, d, -1e6)
    tops = shapes.local_maxima(shapes.reconstruction(low - depth / scale * (1 - 1e-9), low, footprint=near), connectivity=2)
    return segmentation.watershed(-d, measure.label(tops & m, connectivity=2), mask=m, connectivity=2).astype('f8')

def keep(labels, scale, **limits):
    """The objects that fit every limit, with the numbers that they had."""
    t = measure.regionprops_table(labels, properties=('label', 'area', 'bbox', 'axis_major_length'))
    columns = {'area': t['area'] * scale ** 2, 'width': (t['bbox-3'] - t['bbox-1']) * scale}
    fits = np.ones(len(t['label']), bool)
    h, w = labels.shape
    for name, limit in limits.items():
        if name == 'touchingEdge': fits &= ((t['bbox-0'] == 0) | (t['bbox-1'] == 0) | (t['bbox-2'] == h) | (t['bbox-3'] == w)) == limit
        else: fits &= (columns[name] >= limit.get('min', -np.inf)) & (columns[name] <= limit.get('max', np.inf))
    return np.where(np.isin(labels, t['label'][fits]), labels, 0)

def outline(marks, picture, width=1, color='#00ff00', fill=0):
    """An edge pixel has another object or the background within `width` pixels, corners included."""
    size = 2 * width + 1; near = dict(size=size, mode='constant', cval=0)
    edge = (marks > 0) & (ndimage.minimum_filter(marks, **near) != ndimage.maximum_filter(marks, **near))
    share = np.where(edge, 1.0, np.where(marks > 0, fill, 0.0))[..., None]
    rgb = np.array([int(color[i:i + 2], 16) for i in (1, 3, 5)])
    return np.floor(picture * (1 - share) + rgb * share + 0.5)

def run(p, steps, integers):
    source = p
    for step in steps:
        (name, v), = step.items()
        if p.a.ndim == 3: p = gray(p, True)
        if name == 'region': p = crop(p, **v)
        elif name == 'blur': p, integers = p.like(blur(p.a, v['sigma'] / p.scale).astype('f4').astype('f8')), False
        elif name == 'median': p, integers = p.like(median(p.a, v['radius'], p.scale)), False
        elif name == 'morphology': p = p.like(morphology(p.a, v['operation'], v['radius'], p.scale))
        elif name == 'split': p = p.like(split(p.a, v.get('depth', 1), p.scale))
        elif name == 'fillHoles': p = p.like(fill_holes(p.a, v.get('maxArea', np.inf), p.scale))
        elif name == 'subtractBackground':
            back = surface(p.a, v['surface']) if 'surface' in v else mesh(p.a, v['size'] / p.scale, v.get('percentile', 50))
            p, integers = p.like(p.a - back), False
        elif name == 'threshold': p = threshold(p, integers, **v)
        elif name == 'objects':
            # The next step works on the numbers of the objects. Otherwise the table is the result.
            if step is steps[-1]: return table(p, 2)
            p = p.like(measure.label(p.a, connectivity=2))
        elif name == 'outline': p = source.like(outline(p.a, source.a, **v))
        elif name == 'keep':
            p = p.like(keep(p.a, p.scale, **v))
            if step is steps[-1]: return table(p, 2)
        else: raise ValueError(name)
    return pixels(p.a)


SITE = 'docs-astro/public/'
SPOTS = 'tests/fixtures/program-checks/levels.tif'
HOLES = 'tests/fixtures/program-checks/holes.tif'
HEIGHTS = SITE + 'demo-data/scientific/hela/hela-z.gsf'
GALAXY = SITE + 'fixtures/astronomy/m51-f814w.fits'
SCREEN = SITE + 'assets/4d-stem-explorer.png'
READERS = {SCREEN: pillow, SPOTS: raster, HOLES: raster, HEIGHTS: gsf, GALAXY: fits_image}

# One file for each block: its programs, how far one number may be off, and the image.
CHECKS = {
    'threshold': [
        ('spots-li', SPOTS, {}, [{'threshold': {'above': 'li'}}], 0),
        ('spots-band', SPOTS, {}, [{'threshold': {'above': 1200, 'below': 5000}}, {'objects': {}}], 1e-6),
        ('holes-li-below', HOLES, {}, [{'threshold': {'below': 'li'}}], 0),
        ('holes-deviations', HOLES, {}, [{'threshold': {'above': {'deviations': 1}}}], 0),
        ('galaxy-deviations', GALAXY, {}, [{'blur': {'sigma': 1}}, {'threshold': {'above': {'deviations': 3}}}], 0),
        ('heights-low', HEIGHTS, {}, [{'threshold': {'below': {'deviations': 1.5}}}], 0),
    ],
}

CHECKS['median'] = [
    ('spots-1', SPOTS, {}, [{'median': {'radius': 1}}], 0),
    ('spots-7-level-1', SPOTS, {'level': 1}, [{'median': {'radius': 7}}], 0),
    ('holes-1', HOLES, {}, [{'median': {'radius': 1}}], 0),
    ('holes-6', HOLES, {}, [{'median': {'radius': 6}}], 0),
    ('galaxy-4', GALAXY, {}, [{'median': {'radius': 4}}], 0),
    ('heights-20', HEIGHTS, {}, [{'median': {'radius': 20}}], 0),
]

MARK = {'threshold': {'above': 1200}}
CHECKS['morphology'] = [
    ('spots-open', SPOTS, {}, [MARK, {'morphology': {'operation': 'open', 'radius': 3}}], 0),
    ('spots-close', SPOTS, {}, [MARK, {'morphology': {'operation': 'close', 'radius': 6.5}}, {'objects': {}}], 1e-6),
    ('spots-dilate-level-1', SPOTS, {'level': 1}, [MARK, {'morphology': {'operation': 'dilate', 'radius': 5}}], 0),
    ('heights-erode', HEIGHTS, {}, [{'threshold': {'above': 1.36e-6}}, {'morphology': {'operation': 'erode', 'radius': 2}}], 0),
]
# The last number is at most 1e-6 of the range of the image.
CHECKS['subtract-background'] = [
    ('spots-size', SPOTS, {}, [{'subtractBackground': {'size': 30, 'percentile': 20}}], 1e-3),
    ('spots-size-level-1', SPOTS, {'level': 1}, [{'subtractBackground': {'size': 30}}], 1e-3),
    ('holes-size', HOLES, {}, [{'subtractBackground': {'size': 12}}], 1e-4),
    ('holes-plane', HOLES, {}, [{'subtractBackground': {'surface': 1}}], 1e-4),
    ('heights-bent', HEIGHTS, {}, [{'subtractBackground': {'surface': 2}}], 1e-13),
    ('galaxy-bent-twice', GALAXY, {}, [{'subtractBackground': {'surface': 3}}], 1e-4),
]

CHECKS['fill-holes'] = [
    ('spots-all', SPOTS, {}, [{'threshold': {'below': 1500}}, {'fillHoles': {}}, {'objects': {}}], 1e-6),
    ('spots-small', SPOTS, {}, [{'threshold': {'below': 1500}}, {'fillHoles': {'maxArea': 60}}], 0),
    ('spots-small-level-1', SPOTS, {'level': 1}, [{'threshold': {'below': 1500}}, {'fillHoles': {'maxArea': 60}}], 0),
    ('heights-noise', HEIGHTS, {}, [{'threshold': {'above': 1.355e-6}}, {'fillHoles': {'maxArea': 9}}], 0),
]

LOW = {'threshold': {'above': 1100}}
# Pixels at the same distance from two middles may go to either part, so sizes may differ a little.
CHECKS['split'] = [
    ('spots', SPOTS, {}, [LOW, {'split': {}}, {'objects': {}}], 6),
    ('spots-deep', SPOTS, {}, [LOW, {'split': {'depth': 4}}, {'objects': {}}], 6),
    ('spots-level-1', SPOTS, {'level': 1}, [LOW, {'split': {'depth': 2}}, {'objects': {}}], 12),
    ('heights', HEIGHTS, {}, [{'blur': {'sigma': 2}}, {'threshold': {'above': 1.36e-6}}, {'fillHoles': {}}, {'split': {'depth': 2}}, {'objects': {}}], 20),
]

CHECKS['keep'] = [
    ('spots-area', SPOTS, {}, [MARK, {'objects': {}}, {'keep': {'area': {'min': 50, 'max': 400}}}], 1e-6),
    ('spots-inside', SPOTS, {}, [MARK, {'objects': {}}, {'keep': {'touchingEdge': False, 'width': {'max': 20}}}], 1e-6),
    ('spots-edge-level-1', SPOTS, {'level': 1}, [MARK, {'objects': {}}, {'keep': {'touchingEdge': True}}], 1e-6),
    # The picture holds the numbers from before keep.
    ('spots-numbers', SPOTS, {}, [MARK, {'objects': {}}, {'keep': {'area': {'min': 200}}}, {'threshold': {'above': 40}}], 0),
]

CHECKS['outline'] = [
    ('screen-fill', SCREEN, {}, [{'threshold': {'above': 130}}, {'outline': {'color': '#ff8000', 'fill': 0.3}}], 0),
    ('screen-wide', SCREEN, {}, [{'threshold': {'below': 90}}, {'objects': {}}, {'outline': {'color': '#1020f0', 'width': 2}}], 0),
]

def main():
    total = 0
    for block, checks in CHECKS.items():
        if len(sys.argv) > 1 and block not in sys.argv[1:]: continue
        files = {}
        for title, path, open_, steps, near in checks: files.setdefault(path, []).append((title, open_, steps, near))
        for path, programs in files.items():
            data = (ROOT / path).read_bytes()
            integers = path in (SPOTS, SCREEN)
            full, reader = READERS[path](ROOT / path, {})
            out = []
            for title, open_, steps, near in programs:
                size = 2 ** open_.get('level', 0)
                a = READERS[path](ROOT / path, open_)[0] if size > 1 else full
                expect = run(Plane(a, size), steps, integers)
                out.append({'name': title, 'rules': 'programs', 'open': open_, 'steps': steps, 'expect': expect, 'tolerance': {'value': near, 'mean': near, 'share': 0}})
            by = {'reader': reader, 'steps': f'NumPy {np.__version__}, SciPy {scipy.__version__}, scikit-image {skimage.__version__}', 'script': 'scripts/program-checks/shapes.py'}
            text = json.dumps({'schemaVersion': 1, 'input': {'path': path, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}, 'answeredBy': by, 'checks': out}, allow_nan=False)
            name = f'{block}-{Path(path).stem}.check.json'
            (OUT / name).write_text(text + '\n')
            total += len(text); print(name, len(out), 'checks')
    print(total, 'bytes')

if __name__ == '__main__': main()
