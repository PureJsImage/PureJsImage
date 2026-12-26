"""Draws the pages that document.ts describes with ReportLab. Usage: python3 draw.py JOB.json

ReportLab writes the same bytes each time with invariant=1. Lengths are points from the top left corner."""
import json
import sys

from reportlab.lib.utils import ImageReader
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen import canvas


def draw(job):
    out = canvas.Canvas(job["out"], invariant=1, pageCompression=1)
    out.setTitle(job["title"])
    out.setProducer("ReportLab")
    for sheet in job["sheets"]:
        width, height = sheet["width"], sheet["height"]
        out.setPageSize((width, height))
        for op in sheet["ops"]:
            color = op.get("color")
            if op["kind"] == "text":
                font = "Helvetica-Bold" if op.get("bold") else "Helvetica"
                wide = stringWidth(op["text"], font, op["size"])
                back = {"left": 0, "center": wide / 2, "right": wide}[op.get("align", "left")]
                x = last if op["x"] == "after" else op["x"] - back
                last = x + wide
                y = height - op["y"]
                if color:
                    out.setFillColorRGB(*[c / 255 for c in color])
                    out.rect(x, y, wide, 0.72 * op["size"], stroke=0, fill=1)
                out.setFillGray(op.get("gray", 0))
                out.setFont(font, op["size"])
                out.drawString(x, y, op["text"])
            elif op["kind"] == "line":
                out.setStrokeGray(op.get("gray", 0))
                out.setLineWidth(op.get("width", 0.6))
                out.line(op["x1"], height - op["y1"], op["x2"], height - op["y2"])
            elif op["kind"] == "fill":
                out.setFillGray(op["gray"])
                out.rect(op["x"], height - op["y"] - op["h"], op["w"], op["h"], stroke=0, fill=1)
            else:
                photo(out, op, height, color)
        out.showPage()
    out.save()


def photo(out, op, height, color):
    x, y, w, h = op["x"], height - op["y"] - op["h"], op["w"], op["h"]
    if color:
        out.setFillColorRGB(*[c / 255 for c in color])
        out.rect(x, y, w, h, stroke=0, fill=1)
        return
    left, top, right, bottom = op.get("crop", [0, 0, 1, 1])
    whole_w, whole_h = w / (right - left), h / (bottom - top)
    out.saveState()
    path = out.beginPath()
    path.rect(x, y, w, h)
    out.clipPath(path, stroke=0, fill=0)
    if op.get("mirror"):
        out.translate(2 * x + w, 0)
        out.scale(-1, 1)
    out.drawImage(ImageReader(op["file"]), x - left * whole_w, y - (1 - bottom) * whole_h, whole_w, whole_h)
    out.restoreState()


with open(sys.argv[1], encoding="utf-8") as stream:
    for one in json.load(stream):
        draw(one)
