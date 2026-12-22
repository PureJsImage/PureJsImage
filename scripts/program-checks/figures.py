"""Answers for the blocks that make figures. See make.py for the rules and the format.

    python -I scripts/program-checks/figures.py [block ...]
    npx biome format --write tests/fixtures/program-checks

The parameters and the reference of each block are in docs/architecture/image-programs.md.
"""
import hashlib, json, sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).parent))
import numpy as np, PIL
from PIL import Image

from make import OUT, ROOT, Plane, bands, pixels, raster, table

HERE = 'tests/fixtures/program-checks/'
SPOTS, HOLES, DEEP = HERE + 'levels.tif', HERE + 'holes.tif', HERE + 'colors.tif'
READERS = {SPOTS: raster, HOLES: raster, DEEP: bands}
Turn = Image.Transpose


def turn(a, how):
    """Pillow has no pictures with several channels of 16 bits, so it turns one channel at a time."""
    one = lambda c: np.asarray(Image.fromarray(c.astype('f4')).transpose(how)).astype('f8')
    return one(a) if a.ndim == 2 else np.stack([one(a[..., i]) for i in range(a.shape[2])], 2)

def flip(a, direction): return turn(a, Turn.FLIP_LEFT_RIGHT if direction == 'horizontal' else Turn.FLIP_TOP_BOTTOM)


# A name, the file, what is opened, the steps, the answer, and how far one number may be off.

CHECKS = {
    'flip': [
        ('holes-horizontal', HOLES, {}, [{'flip': {'direction': 'horizontal'}}], lambda a: flip(a, 'horizontal'), 0),
        ('colors-vertical', DEEP, {}, [{'flip': {'direction': 'vertical'}}], lambda a: flip(a, 'vertical'), 0),
        # The table names places in the file, so it is the table of the image as it was.
        ('objects-level-1', SPOTS, {'level': 1}, [{'flip': {'direction': 'horizontal'}}, {'threshold': {'above': 1200}}, {'objects': {}}], lambda a: table(Plane((a > 1200) * 1., 2), 2), 1e-6),
    ],
}


def main():
    for block, checks in CHECKS.items():
        if len(sys.argv) > 1 and block not in sys.argv[1:]: continue
        files = {}
        for title, path, *rest in checks: files.setdefault(path, []).append((title, *rest))
        for path, programs in files.items():
            data, out = (ROOT / path).read_bytes(), []
            for title, open_, steps, answer, near in programs:
                a, reader = READERS[path](ROOT / path, open_)
                made = answer(a)
                expect = made if isinstance(made, dict) else pixels(made)
                out.append({'name': title, 'rules': 'programs', 'open': open_, 'steps': steps, 'expect': expect, 'tolerance': {'value': near, 'mean': near, 'share': 0}})
            by = {'reader': reader, 'steps': f'Pillow {PIL.__version__}, NumPy {np.__version__}', 'script': 'scripts/program-checks/figures.py'}
            text = json.dumps({'schemaVersion': 1, 'input': {'path': path, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}, 'answeredBy': by, 'checks': out}, allow_nan=False)
            name = f'{block}-{Path(path).stem}.check.json'
            (OUT / name).write_text(text + '\n'); print(name, len(out), 'checks')


if __name__ == '__main__': main()
