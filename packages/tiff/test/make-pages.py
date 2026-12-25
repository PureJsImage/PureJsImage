"""Writes pages.tif next to this file: four pages of different size, type and orientation.

Run with tifffile and Pillow installed. It prints the pixels that Pillow reads, for tiff.ts.
"""
import hashlib
import pathlib

import numpy as np
import tifffile
from PIL import Image, ImageOps

path = pathlib.Path(__file__).with_name('pages.tif')
row, column = np.indices((20, 30))
color = np.stack([column * 8, row * 12, column + row], -1).astype('uint8')
with tifffile.TiffWriter(path) as file:
    options = {'compression': 'zlib', 'metadata': None, 'software': False}
    file.write(color, photometric='rgb', **options)
    file.write(color, photometric='rgb', extratags=[(274, 'H', 1, 6, True)], **options)
    file.write(color[:9, :12, 0], photometric='minisblack', **options)
    file.write(color[..., 1] > 99, photometric='minisblack', metadata=None, software=False)
with Image.open(path) as image:
    for page in range(4):
        image.seek(page)
        turned = ImageOps.exif_transpose(image)
        print(turned.size, hashlib.sha256(np.array(turned.convert('RGB')).tobytes()).hexdigest())
