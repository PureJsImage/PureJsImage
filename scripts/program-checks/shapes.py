"""Answers for the blocks that find and separate objects. See make.py for the rules and the format.

    python -I scripts/program-checks/shapes.py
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
from skimage import filters

from make import OUT, ROOT, Plane, blur, crop, fits_image, gsf, pixels, raster, table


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

def run(p, steps, integers):
    for step in steps:
        (name, v), = step.items()
        if name == 'region': p = crop(p, **v)
        elif name == 'blur': p, integers = p.like(blur(p.a, v['sigma'] / p.scale).astype('f4').astype('f8')), False
        elif name == 'median': p, integers = p.like(median(p.a, v['radius'], p.scale)), False
        elif name == 'threshold': p = threshold(p, integers, **v)
        elif name == 'objects': return table(p, 2)
        else: raise ValueError(name)
    return pixels(p.a)


SITE = 'docs-astro/public/'
SPOTS = 'tests/fixtures/program-checks/levels.tif'
HOLES = 'tests/fixtures/program-checks/holes.tif'
HEIGHTS = SITE + 'demo-data/scientific/hela/hela-z.gsf'
GALAXY = SITE + 'fixtures/astronomy/m51-f814w.fits'
READERS = {SPOTS: raster, HOLES: raster, HEIGHTS: gsf, GALAXY: fits_image}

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

def main():
    total = 0
    for block, checks in CHECKS.items():
        files = {}
        for title, path, open_, steps, near in checks: files.setdefault(path, []).append((title, open_, steps, near))
        for path, programs in files.items():
            data = (ROOT / path).read_bytes()
            integers = path == SPOTS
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
