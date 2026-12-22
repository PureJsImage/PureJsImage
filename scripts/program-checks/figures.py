"""Answers for the blocks that make figures. See make.py for the rules and the format.

    python -I scripts/program-checks/figures.py [block ...]
    npx biome format --write tests/fixtures/program-checks

The parameters and the reference of each block are in docs/architecture/image-programs.md.
"""
import hashlib, json, sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).parent))
import numpy as np, PIL, scipy, skimage
from skimage.color import label2rgb
from PIL import Image
from scipy.ndimage import map_coordinates
from skimage.exposure import match_histograms, rescale_intensity
from skimage.filters import gaussian, unsharp_mask

from make import OUT, ROOT, Plane, bands, pixels, raster, table

HERE = 'tests/fixtures/program-checks/'
SPOTS, HOLES, DEEP = HERE + 'levels.tif', HERE + 'holes.tif', HERE + 'colors.tif'
DATE = HERE + 'after.tif'
READERS = {DATE: raster, SPOTS: raster, HOLES: raster, DEEP: bands}
Turn = Image.Transpose


def turn(a, how):
    """Pillow has no pictures with several channels of 16 bits, so it turns one channel at a time."""
    one = lambda c: np.asarray(Image.fromarray(c.astype('f4')).transpose(how)).astype('f8')
    return one(a) if a.ndim == 2 else np.stack([one(a[..., i]) for i in range(a.shape[2])], 2)

def flip(a, direction): return turn(a, Turn.FLIP_LEFT_RIGHT if direction == 'horizontal' else Turn.FLIP_TOP_BOTTOM)

def slant(a, degrees):
    """Four samples for each pixel, by their distance. The size is the box around the turned image."""
    h, w = a.shape[:2]; r = np.radians(degrees % 360); c, s = np.cos(r), np.sin(r)
    H, W = (int(np.ceil(v - 1e-9)) for v in (w * abs(s) + h * abs(c), w * abs(c) + h * abs(s)))
    y, x = np.mgrid[:H, :W]; x = x + .5 - W / 2; y = y + .5 - H / 2
    # Two empty pixels on every side, because SciPy has another rule for the last half of a pixel.
    at = [-s * x + c * y + h / 2 + 1.5, c * x + s * y + w / 2 + 1.5]
    mix = lambda v, order=1: map_coordinates(np.pad(v.astype('f8'), 2), at, order=order)
    if a.ndim == 3:
        share = mix(np.ones((h, w)))
        rgb = [np.floor(mix(a[..., i]) / np.where(share > 0, share, 1) + .5) for i in range(3)]
        return np.stack([*rgb, np.floor(share * 65535 + .5)], 2)
    have = np.isfinite(a); share = mix(have)
    return np.where(mix(have, 0) > 0, mix(np.where(have, a, 0)) / np.where(share > 0, share, 1), np.nan)

def sharpen(a, sigma, amount):
    """unsharp_mask mirrors the image outside, so repeat the edge first. With gaps, do its steps with the samples present."""
    n = int(4 * sigma + .5) + 1; pad = lambda v: np.pad(v, n, mode='edge')
    if a.ndim == 3:
        one = lambda c: unsharp_mask(pad(c / 65535), radius=sigma, amount=amount)[n:-n, n:-n]
        return np.floor(np.stack([one(a[..., i]) for i in range(3)], 2) * 65535 + .5)
    have = np.isfinite(a); smooth = lambda v: gaussian(v, sigma, mode='nearest', truncate=4, preserve_range=True)
    return np.where(have, a + amount * (a - smooth(np.where(have, a, 0)) / np.maximum(smooth(have * 1.), 1e-300)), np.nan)

def match_color(a, b):
    """In float64 and one channel at a time, because the result of a color picture is cut to whole numbers."""
    have = np.isfinite(a); out = np.full(a.shape, np.nan); out[have] = match_histograms(a[have], b[np.isfinite(b)]); return out

def match_dates(a):
    # Two dates of one place. The other one has another size, and both have pixels without a value.
    return match_color(a, raster(ROOT / HERE / 'before.tif', {})[0])

def match_page(a):
    b = np.asarray(Image.open(ROOT / HERE / 'page-before.png')).astype('f8')
    # The page has 8 bits and the colors 16.
    return np.stack([np.floor(match_color(a[..., i], b[..., i]) * 257 + .5) for i in range(3)], 2)


def merge(*lights):
    """Each image as light of one color. Without a range, percentiles 1 and 99 are black and full color."""
    total = 0
    for a, color, *known in lights:
        have = np.isfinite(a); low, high = known or np.percentile(a[have], [1, 99])
        light = np.where(have, rescale_intensity(np.where(have, a, 0), in_range=(low, high), out_range=(0., 1.)), 0)
        total = total + light[..., None] * np.array(color)
    return np.floor(np.minimum(total, 1) * 255 + .5)

def merge_dates(a):
    # The other date begins 10 pixels further west and 12 further north, so cut both to the shared part.
    b = raster(ROOT / HERE / 'before.tif', {})[0]
    return merge((a[:99, :131], (1, 0, 1), 7000, 12000), (b[12:, 10:], (0, 1, 0)))


def overlay_mask(a):
    # Saturation 1 and no color for the background keep the picture. This one is 16 bits, so round it to 8 bits first.
    under = np.floor(a / 257 + .5)
    return np.floor(label2rgb((a[..., 0] > 30000) * 1, under / 255, colors=[(1, 128 / 255, 0)], alpha=.25, bg_label=0, bg_color=None, saturation=1) * 255 + .5)


# A name, the file, what is opened, the steps, the answer, how far one number may be off, and other files.

CHECKS = {
    'flip': [
        ('holes-horizontal', HOLES, {}, [{'flip': {'direction': 'horizontal'}}], lambda a: flip(a, 'horizontal'), 0),
        ('colors-vertical', DEEP, {}, [{'flip': {'direction': 'vertical'}}], lambda a: flip(a, 'vertical'), 0),
        # The table names places in the file, so it is the table of the image as it was.
        ('objects-level-1', SPOTS, {'level': 1}, [{'flip': {'direction': 'horizontal'}}, {'threshold': {'above': 1200}}, {'objects': {}}], lambda a: table(Plane((a > 1200) * 1., 2), 2), 1e-6),
    ],
    'rotate': [
        ('holes-90', HOLES, {}, [{'rotate': {'degrees': 90}}], lambda a: turn(a, Turn.ROTATE_270), 0),
        ('colors-270', DEEP, {}, [{'rotate': {'degrees': -90}}], lambda a: turn(a, Turn.ROTATE_90), 0),
        ('objects-90', SPOTS, {'level': 1}, [{'threshold': {'above': 1200}}, {'rotate': {'degrees': 90}}, {'objects': {}}], lambda a: table(Plane((a > 1200) * 1., 2), 2), 1e-6),
        ('holes-30', HOLES, {}, [{'rotate': {'degrees': 30}}], lambda a: slant(a, 30), 1e-3),
        ('colors-slightly', DEEP, {}, [{'rotate': {'degrees': -2.5}}], lambda a: slant(a, -2.5), 1),
    ],
    'sharpen': [
        ('holes', HOLES, {}, [{'sharpen': {'sigma': 1.5, 'amount': 2}}], lambda a: sharpen(a, 1.5, 2), 1e-3),
        ('colors', DEEP, {}, [{'sharpen': {}}], lambda a: sharpen(a, 1, 1), 1),
        ('spots-level-1', SPOTS, {'level': 1}, [{'sharpen': {'sigma': 6, 'amount': 0.5}}], lambda a: sharpen(a, 3, .5), 1e-2),
    ],
    'match-color': [
        ('dates', DATE, {}, [{'matchColor': {'with': {'open': {'file': 'before'}}}}], match_dates, 1e-3, {'before': 'before.tif'}),
        ('page', DEEP, {}, [{'matchColor': {'with': {'open': {'file': 'page'}}}}], match_page, 0, {'page': 'page-before.png'}),
    ],
    'merge': [
        ('dates', DATE, {}, [{'merge': {'magenta': 'source', 'green': {'open': {'file': 'before'}}, 'ranges': {'magenta': {'min': 7000, 'max': 12000}}}}], merge_dates, 1, {'before': 'before.tif'}),
    ],
    'overlay': [
        ('mask', DEEP, {}, [{'overlay': {'with': {'steps': [{'threshold': {'above': 30000, 'component': 0}}]}, 'color': '#ff8000', 'opacity': 0.25}}], overlay_mask, 1),
    ],
}


def main():
    for block, checks in CHECKS.items():
        if len(sys.argv) > 1 and block not in sys.argv[1:]: continue
        files = {}
        for title, path, *rest in checks: files.setdefault(path, []).append((title, *rest))
        for path, programs in files.items():
            data, out = (ROOT / path).read_bytes(), []
            for title, open_, steps, answer, near, *files_ in programs:
                a, reader = READERS[path](ROOT / path, open_)
                made = answer(a)
                expect = made if isinstance(made, dict) else pixels(made)
                others = {'inputs': {key: HERE + name for key, name in files_[0].items()}} if files_ else {}
                out.append({'name': title, 'rules': 'programs', 'open': open_, **others, 'steps': steps, 'expect': expect, 'tolerance': {'value': near, 'mean': near, 'share': 0}})
            by = {'reader': reader, 'steps': f'Pillow {PIL.__version__}, NumPy {np.__version__}, SciPy {scipy.__version__}, scikit-image {skimage.__version__}', 'script': 'scripts/program-checks/figures.py'}
            text = json.dumps({'schemaVersion': 1, 'input': {'path': path, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}, 'answeredBy': by, 'checks': out}, allow_nan=False)
            name = f'{block}-{Path(path).stem}.check.json'
            (OUT / name).write_text(text + '\n'); print(name, len(out), 'checks')


if __name__ == '__main__': main()
