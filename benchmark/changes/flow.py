"""Draws documents of headings, paragraphs, tables and photos as PDF.

Usage: python3 -I flow.py JOB.json, where the job is {"by": "reportlab" | "cairo", "out": FILE, "doc": DOCUMENT}.
The two programs break lines and pages in their own way."""
import io
import json
import sys


def reportlab(doc, out):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, letter
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.utils import ImageReader
    from reportlab.platypus import Image, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    font = doc["font"]
    face = {"serif": ("Times-Roman", "Times-Bold"), "sans": ("Helvetica", "Helvetica-Bold")}[font]
    body = ParagraphStyle("body", fontName=face[0], fontSize=doc["size"], leading=doc["size"] * 1.35, spaceAfter=7)
    title = ParagraphStyle("title", fontName=face[1], fontSize=doc["size"] * 1.5, leading=doc["size"] * 2, spaceAfter=6)
    note = ParagraphStyle("note", parent=body, fontSize=doc["size"] * 0.92)
    size = letter if doc["paper"] == "letter" else A4

    def running(canvas, template):
        canvas.saveState()
        canvas.setFont(face[0], 8.5)
        canvas.drawString(60, size[1] - 34, doc["header"])
        canvas.drawRightString(size[0] - 60, 30, "Page %d" % canvas.getPageNumber())
        canvas.restoreState()

    flow = []
    for block in doc["blocks"]:
        kind = block["kind"]
        if kind == "title":
            flow.append(Paragraph(block["text"], title))
        elif kind == "words":
            flow.append(Paragraph(block["text"], body))
        elif kind == "break":
            flow.append(PageBreak())
        elif kind == "photo":
            wide, high = ImageReader(block["file"]).getSize()
            flow.append(Image(block["file"], width=block["width"], height=block["width"] * high / wide, hAlign="LEFT"))
            flow.append(Spacer(1, 3))
            flow.append(Paragraph(block["caption"], note))
        elif kind == "table":
            flow.append(Paragraph(block["caption"], note))
            table = Table(block["rows"], hAlign="LEFT", repeatRows=1)
            style = [
                ("FONT", (0, 0), (-1, -1), face[0], doc["size"] * 0.95),
                ("FONT", (0, 0), (-1, 0), face[1], doc["size"] * 0.95),
                ("LINEBELOW", (0, 0), (-1, 0), 0.8, colors.black),
                ("ALIGN", (1, 0), (-1, -1), "RIGHT"),
            ]
            if doc["grid"]:
                style.append(("GRID", (0, 0), (-1, -1), 0.4, colors.grey))
            table.setStyle(TableStyle(style))
            flow.append(table)
            flow.append(Spacer(1, 10))
    template = SimpleDocTemplate(out, pagesize=size, leftMargin=60, rightMargin=60, topMargin=56, bottomMargin=56, invariant=1)
    template.build(flow, onFirstPage=running, onLaterPages=running)


def cairo(doc, out):
    import cairo as kairo
    from PIL import Image

    wide, high = (612, 792) if doc["paper"] == "letter" else (595, 842)
    surface = kairo.PDFSurface(out, wide, high)
    pen = kairo.Context(surface)
    face = "DejaVu Serif" if doc["font"] == "serif" else "DejaVu Sans"
    size = doc["size"] * 0.92
    left, right, top, bottom = 58, wide - 58, 64, high - 60
    state = {"page": 0, "y": top}

    def choose(scale=1.0, bold=False):
        weight = kairo.FONT_WEIGHT_BOLD if bold else kairo.FONT_WEIGHT_NORMAL
        pen.select_font_face(face, kairo.FONT_SLANT_NORMAL, weight)
        pen.set_font_size(size * scale)

    def show(x, y, text):
        pen.move_to(x, y)
        pen.show_text(text)

    def begin():
        state["page"] += 1
        state["y"] = top
        choose(0.8)
        show(left, 34, doc["header"])
        text = "Page %d" % state["page"]
        show(right - pen.text_extents(text).x_advance, high - 28, text)

    def room(height):
        if state["y"] + height > bottom:
            surface.show_page()
            begin()

    def paragraph(text, scale=1.0, bold=False, after=7):
        choose(scale, bold)
        line = ""
        lines = []
        for word in text.split():
            longer = (line + " " + word).strip()
            if pen.text_extents(longer).x_advance > right - left and line:
                lines.append(line)
                line = word
            else:
                line = longer
        lines.append(line)
        for line in lines:
            room(size * scale * 1.4)
            choose(scale, bold)
            state["y"] += size * scale * 1.4
            show(left, state["y"], line)
        state["y"] += after

    begin()
    # The PDF surface reads the pixels when a page ends.
    kept = []
    for block in doc["blocks"]:
        kind = block["kind"]
        if kind == "title":
            paragraph(block["text"], 1.45, True)
        elif kind == "words":
            paragraph(block["text"])
        elif kind == "break":
            surface.show_page()
            begin()
        elif kind == "photo":
            with open(block["file"], "rb") as stream:
                data = stream.read()
            picture = Image.open(io.BytesIO(data)).convert("RGB")
            w, h = picture.size
            shown = block["width"] * h / w
            room(shown + 24)
            pixels = picture.convert("RGBA")
            r, g, b, a = pixels.split()
            raw = bytearray(Image.merge("RGBA", (b, g, r, a)).tobytes())
            image = kairo.ImageSurface.create_for_data(raw, kairo.FORMAT_RGB24, w, h)
            image.set_mime_data("image/jpeg", data)
            kept += [raw, image, data]
            pen.save()
            pen.translate(left, state["y"] + 4)
            pen.scale(block["width"] / w, shown / h)
            pen.set_source_surface(image, 0, 0)
            pen.paint()
            pen.restore()
            pen.set_source_rgb(0, 0, 0)
            state["y"] += shown + 6
            paragraph(block["caption"], 0.92)
        elif kind == "table":
            paragraph(block["caption"], 0.92, after=2)
            rows = block["rows"]
            choose(0.95, True)
            widths = [max(pen.text_extents(row[i]).x_advance for row in rows) + 16 for i in range(len(rows[0]))]
            for index, row in enumerate(rows):
                room(size * 1.6)
                state["y"] += size * 1.6
                x = left
                choose(0.95, index == 0)
                for i, cell in enumerate(row):
                    wide_cell = pen.text_extents(cell).x_advance
                    show(x + 4 if i == 0 else x + widths[i] - 6 - wide_cell, state["y"], cell)
                    x += widths[i]
                if index == 0 or doc["grid"]:
                    pen.set_line_width(0.5)
                    pen.move_to(left, state["y"] + 4)
                    pen.line_to(x, state["y"] + 4)
                    pen.stroke()
            state["y"] += 12
    surface.finish()


def scan(doc, out):
    """A PDF file whose pages are only pictures, from the pages of another one."""
    from reportlab.pdfgen import canvas

    paper = canvas.Canvas(out, invariant=1)
    for page in doc["pages"]:
        paper.setPageSize((page["width"], page["height"]))
        paper.drawImage(page["file"], 0, 0, page["width"], page["height"])
        paper.showPage()
    paper.save()


def catalog(doc, out):
    """Pages with photos and lines of text at given places, in points from the left and the top."""
    from reportlab.pdfgen import canvas

    wide, high = doc["size"]
    paper = canvas.Canvas(out, pagesize=(wide, high), invariant=1)
    for page in doc["pages"]:
        for x, y, w, h, file in page["photos"]:
            paper.drawImage(file, x, high - y - h, w, h)
        for x, y, size, text in page["texts"]:
            paper.setFont(doc["face"], size)
            paper.drawString(x, high - y, text)
        paper.showPage()
    paper.save()


with open(sys.argv[1], encoding="utf-8") as stream:
    job = json.load(stream)
{"reportlab": reportlab, "cairo": cairo, "scan": scan, "catalog": catalog}[job["by"]](job["doc"], job["out"])
