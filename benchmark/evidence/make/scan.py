"""Turns a PDF into pictures of its pages, as an office scanner does. Usage: python3 scan.py FILE.pdf paper|marks

`paper` gives a slightly turned gray page with noise. `marks` turns the page by the same angle and keeps the colors,
so that the true places can be found."""
import io
import subprocess
import sys

import numpy as np
from PIL import Image, ImageFilter
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

path, kind = sys.argv[1:]
paper = kind == "paper"
smooth = [] if paper else ["-aa", "no", "-aaVector", "no"]
drawn = subprocess.run(["pdftoppm", "-r", "150", *smooth, path], check=True, capture_output=True).stdout
pages = []
while drawn:
    fields = drawn[:32].split(maxsplit=4)
    width, height = int(fields[1]), int(fields[2])
    start = drawn.index(b"255") + 4
    pages.append(np.frombuffer(drawn, np.uint8, width * height * 3, start).reshape(height, width, 3))
    drawn = drawn[start + width * height * 3:]
out = canvas.Canvas(path, invariant=1)
out.setProducer("Office Scanner")
random = np.random.default_rng(1932)
for index, page in enumerate(pages):
    angle = 0.7 if index % 2 == 0 else -0.5
    size = (page.shape[1] * 72 / 150, page.shape[0] * 72 / 150)
    if paper:
        gray = Image.fromarray(page).convert("L").rotate(angle, Image.Resampling.BICUBIC, fillcolor=255)
        gray = gray.filter(ImageFilter.GaussianBlur(0.6))
        shade = np.linspace(232, 247, page.shape[1])[None, :] / 255
        noisy = np.asarray(gray) * shade + random.normal(0, 5, page.shape[:2])
        image, stream = Image.fromarray(np.clip(noisy, 0, 255).astype(np.uint8)), io.BytesIO()
        image.save(stream, "JPEG", quality=70)
        stream.seek(0)
        image = ImageReader(stream)
    else:
        image = ImageReader(Image.fromarray(page).rotate(angle, Image.Resampling.NEAREST, fillcolor=(255, 255, 255)))
    out.setPageSize(size)
    out.drawImage(image, 0, 0, *size)
    out.showPage()
out.save()
