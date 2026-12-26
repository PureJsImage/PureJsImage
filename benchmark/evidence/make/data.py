"""Makes the measured data and works out the true values with NumPy. Usage: python3 data.py TASK REPOSITORY FOLDER

Writes the files into FOLDER and prints the truth as JSON. Nothing here uses the library that is measured."""
import json
import re
import shutil
import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image, TiffImagePlugin
from scipy import ndimage

task, root, folder = sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3])


credits = {
    "raman-wood": """wood.wdf: a cropped and averaged part of a Raman map of delignified wood. Md. Tipu Sultan, Mikko Juhani Valkonen,
Muhammad Awais, Paula Nousiainen, Kristiina Lillqvist, Shennan Wang and Lauri Rautkari. Acetylation of Never-Dried Wood via
Diffusion-Driven Solvent Exchange. Zenodo (2026), CC BY 4.0.
https://doi.org/10.5281/zenodo.20675391
https://creativecommons.org/licenses/by/4.0/
""",
    "height-region": """cell.gsf: HeLa Z topography, renamed. Florina Marxer, Carlos Sanchez-Cano, Marta Gallego, Tomasz Wrobel,
Wolfgang J. Parak, Rainer Hillenbrand and Martin Schnell (2025), CC BY 4.0.
https://doi.org/10.5281/zenodo.15789575
https://creativecommons.org/licenses/by/4.0/
""",
    "scan-direction": """scan.sxm: Nanonis AFM acquisition A151216.123306-02602, renamed. FAIRmat-NFDI pynxtools-spm contributors, Apache-2.0.
https://github.com/FAIRmat-NFDI/pynxtools-spm
""",
}


def grid(values):
    """A map for the scorer. Missing samples are null, which JSON has and NaN is not."""
    values = np.asarray(values, float)
    flat = [None if not np.isfinite(v) else float(np.float32(v)) for v in values.ravel()]
    return {"width": values.shape[1], "height": values.shape[0], "values": flat}


def blocks(data):
    """The named blocks of a WDF file, as start and end of what stands behind their header."""
    found, at = {}, 0
    while at + 16 <= len(data):
        length = struct.unpack_from("<Q", data, at + 8)[0]
        found.setdefault(data[at:at + 4].decode("latin1"), (at + 16, at + length))
        at += length
    return found


def raman(data):
    """Shifts, spectra as [row, column, channel] and the stage positions of a WDF map."""
    where = blocks(data)
    channels = struct.unpack_from("<I", data, 60)[0]
    start = where["XLST"][0]
    shifts = np.frombuffer(data, "<f4", channels, start + 8).astype(float)
    flags = struct.unpack_from("<I", data, where["WMAP"][0])[0]
    width, height = struct.unpack_from("<II", data, where["WMAP"][0] + 32)
    values = np.frombuffer(data, "<f4", width * height * channels, where["DATA"][0]).astype(float)
    count, at, origins = struct.unpack_from("<I", data, where["ORGN"][0])[0], where["ORGN"][0] + 4, {}
    for _ in range(count):
        kind = struct.unpack_from("<I", data, at)[0] & 0x7FFFFFFF
        origins[kind] = np.frombuffer(data, "<f8", width * height, at + 24)
        at += 24 + 8 * width * height
    if flags & 2:  # The first axis runs along a column.
        order = lambda a, *more: a.reshape(width, height, *more).swapaxes(0, 1)
    else:
        order = lambda a, *more: a.reshape(height, width, *more)
    return shifts, order(values, channels), order(origins[3]), order(origins[4])


def ratio(shifts, spectra, windows):
    """Peak A over peak B. Each peak is the sum of its channels less the mean background for each of them."""
    net = []
    for peak, background in windows:
        inside = (shifts >= peak[0]) & (shifts <= peak[1])
        beside = (shifts >= background[0]) & (shifts <= background[1])
        net.append(spectra[..., inside].sum(-1) - inside.sum() * spectra[..., beside].mean(-1))
    with np.errstate(divide="ignore", invalid="ignore"):
        return net[0], net[1], net[0] / net[1]


def near(value, share=2e-3):
    return max(abs(value) * share, 1e-12)


def raman_wood():
    source = root / "docs-astro/public/measurements/v1/wood.wdf"
    shutil.copyfile(source, folder / "wood.wdf")
    shifts, spectra, _, _ = raman(source.read_bytes())
    a, b, r = ratio(shifts, spectra, [((1084, 1102), (988, 1016)), ((1368, 1387), (1470, 1499))])
    values, answer = [], []
    for y, x in np.argwhere(r > 2.6):
        item, place = f"{x},{y}", {"file": "wood.wdf", "at": [int(x), int(y)], "map": "ratio"}
        answer.append(item)
        table = [[float(s), float(v)] for s, v in zip(shifts, spectra[y, x])]
        for name, value in (("net-a", a[y, x]), ("net-b", b[y, x]), ("ratio", r[y, x])):
            one = {"item": item, "name": name, "value": float(value), "tolerance": near(value), "places": [place]}
            values.append(one | ({"table": table} if name == "ratio" else {}))
    items = [f"{x},{y}" for y in range(r.shape[0]) for x in range(r.shape[1])]
    return {"answer": answer, "items": items, "gaps": [], "values": values, "maps": {"ratio": grid(r)}}


def raman_stage():
    width, height, channels = 20, 16, 180
    random = np.random.default_rng(7401)
    shifts = np.linspace(1210.0, 852.0, channels)
    y, x = np.mgrid[0:height, 0:width]
    grain = lambda cx, cy, size: np.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * size**2))
    first = 260 + 420 * grain(14, 4, 1.4) + 150 * grain(5, 11, 3)
    second = 330 + 40 * np.sin(x / 3) + 30 * np.cos(y / 2)
    peak = lambda center, wide: np.exp(-((shifts - center) ** 2) / (2 * wide**2))
    spectra = first[..., None] * peak(960, 5) + second[..., None] * peak(1072, 6) + 40 + 0.02 * (shifts - 852)
    spectra = (spectra + random.normal(0, 1.5, spectra.shape)).astype("<f4")
    spectra[2, 3, 60:75] = np.nan
    spectra[9, 17] = 0
    spectra[13, 8] = 0
    payload = spectra.swapaxes(0, 1).tobytes()  # The stage moved along Y first.
    stage = [(-118.0 + 2.5 * x).T.ravel(), (64.0 - 2.5 * y).T.ravel()]
    points = width * height
    block = lambda name, body: name + struct.pack("<IQ", 1, 16 + len(body)) + body
    head = bytearray(512)
    head[:4] = b"WDF1"
    struct.pack_into("<IQ", head, 4, 1, 512)
    struct.pack_into("<IQQ", head, 60, channels, points, points)
    struct.pack_into("<IIII", head, 80, 1, 1, channels, 2)
    struct.pack_into("<I", head, 132, 3)
    struct.pack_into("<I", head, 152, 6)
    area = bytearray(48)
    struct.pack_into("<I", area, 0, 2)
    struct.pack_into("<ffffff", area, 8, -118.0, 64.0, 0, 2.5, -2.5, 0)  # The first place, then the steps.
    struct.pack_into("<III", area, 32, width, height, 1)
    origin = struct.pack("<I", 2)
    for index, values in enumerate(stage):
        origin += struct.pack("<II16s", 0x80000003 + index, 5, b"XY"[index:index + 1]) + values.astype("<f8").tobytes()
    data = bytes(head) + block(b"WMAP", bytes(area)) + block(b"ORGN", origin)
    data += block(b"XLST", struct.pack("<II", 1, 1) + shifts.astype("<f4").tobytes()) + block(b"DATA", payload)
    (folder / "mineral.wdf").write_bytes(data)
    axis, read, across, down = raman(data)
    a, b, r = ratio(axis, read, [((940, 980), (890, 920)), ((1050, 1095), (1120, 1160))])
    values, answer, gaps = [], [], []
    for row, column in np.ndindex(r.shape):
        item = f"{column},{row}"
        place = {"file": "mineral.wdf", "at": [column, row], "map": "ratio"}
        if not np.isfinite(r[row, column]):
            gaps.append({"item": item, "name": "ratio", "reasons": ["unclear", "not-stated"]})
        elif r[row, column] > 1.5:
            answer.append(item)
            v = r[row, column]
            values.append({"item": item, "name": "ratio", "value": float(v), "tolerance": near(v), "places": [place]})
            for name, stage_at in (("stage-x", across), ("stage-y", down)):
                values.append({"item": item, "name": name, "value": float(stage_at[row, column]), "tolerance": 0.01,
                               "unit": "µm", "places": [place]})
    items = [f"{column},{row}" for row, column in np.ndindex(r.shape)]
    return {"answer": answer, "items": items, "gaps": gaps, "values": values, "maps": {"ratio": grid(r)}}


def height_region():
    source = root / "docs-astro/public/demo-data/scientific/hela/hela-z.gsf"
    shutil.copyfile(source, folder / "cell.gsf")
    data = source.read_bytes()
    end = data.index(b"\0")
    fields = dict(line.split("=", 1) for line in data[:end].decode("latin1").splitlines() if "=" in line)
    fields = {k.strip(): v.strip() for k, v in fields.items()}
    width, height = int(fields["XRes"]), int(fields["YRes"])
    heights = np.frombuffer(data, "<f4", width * height, end + 4 - end % 4).reshape(height, width).astype(float)
    x, y, w, h = 150, 40, 48, 32
    part = heights[y:y + h, x:x + w]
    row, column = np.unravel_index(part.argmax(), part.shape)
    top = [int(x + column), int(y + row)]
    unit = fields["ZUnits"]
    return {
        "answer": [f"{top[0]},{top[1]}"],
        "items": ["region", *[f"{i},{j}" for j in range(height) for i in range(width)]],
        "gaps": [],
        "values": [
            {"item": "region", "name": "mean-height", "value": float(part.mean()), "tolerance": near(part.mean(), 1e-4),
             "unit": unit, "places": [{"file": "cell.gsf", "region": [x, y, w, h], "map": "height"}]},
            {"item": f"{top[0]},{top[1]}", "name": "height", "value": float(part.max()), "tolerance": near(part.max(), 1e-4),
             "unit": unit, "places": [{"file": "cell.gsf", "at": top, "map": "height"}]},
        ],
        "maps": {"height": grid(heights)},
    }


def scan_direction():
    source = root / "tests/fixtures/scientific-surface/nanonis-afm-generic4.sxm"
    shutil.copyfile(source, folder / "scan.sxm")
    data = source.read_bytes()
    end = data.index(b"\x1a\x04")
    header = data[:end].decode("latin1")
    field = lambda name: re.search(rf":{name}:\n(.*?)\n:", header, re.S).group(1)
    width, height = map(int, field("SCAN_PIXELS").split())
    rows = [line.split("\t")[1:] for line in field("DATA_INFO").splitlines()[1:] if line.strip()]
    index = [row[1] for row in rows].index("Frequency_Shift")
    planes = np.frombuffer(data, ">f4", 2 * len(rows) * width * height, end + 2).reshape(-1, height, width)
    shift = planes[2 * index].astype(float)  # Each channel is stored forward, then backward.
    if field("SCAN_DIR").strip() == "up":
        shift = shift[::-1]
    unit = rows[index][2]
    values = []
    for item, (x, y, w, h) in {"left": (8, 90, 40, 30), "right": (80, 8, 40, 30)}.items():
        mean = shift[y:y + h, x:x + w].mean()
        values.append({"item": item, "name": "mean", "value": float(mean), "tolerance": near(mean, 1e-4), "unit": unit,
                       "places": [{"file": "scan.sxm", "region": [x, y, w, h], "map": "shift"}]})
    answer = max(values, key=lambda one: one["value"])["item"]
    return {"answer": [answer], "items": ["left", "right"], "gaps": [], "values": values, "maps": {"shift": grid(shift)}}


def field_cube():
    width, height, bands = 48, 40, 64
    random = np.random.default_rng(510)
    waves = np.round(np.linspace(420.0, 924.0, bands), 1)
    y, x = np.mgrid[0:height, 0:width]
    green = 0.25 + 0.2 * np.sin(x / 7) * np.cos(y / 6)
    for cx, cy in ((9, 7), (37, 12), (22, 31)):
        green = green + 0.42 * np.exp(-((x - cx) ** 2 + (y - cy) ** 2) / 5)
    green = np.clip(green, 0, 0.93)[..., None]
    plant = 0.05 + 0.03 * np.exp(-((waves - 550) ** 2) / 800) + 0.42 / (1 + np.exp(-(waves - 715) / 11))
    soil = 0.08 + 0.00032 * (waves - 420)
    cube = 10000 * (green * plant + (1 - green) * soil) + random.normal(0, 25, (height, width, bands))
    cube = np.clip(np.round(cube), 0, 60000).astype("<u2")
    noise = [k for k in range(bands) if 755 < waves[k] < 772]
    cube[..., noise] = random.integers(0, 9000, (height, width, len(noise)))
    dead = [(5, 30), (31, 23), (18, 2)]
    for row, column in dead:
        cube[row, column] = 65535
    (folder / "field.img").write_bytes(cube.swapaxes(1, 2).tobytes())
    good = ", ".join("0" if k in noise else "1" for k in range(bands))
    (folder / "field.hdr").write_text(f"""ENVI
description = {{Field trial, reflectance times 10000}}
samples = {width}
lines = {height}
bands = {bands}
header offset = 0
file type = ENVI Standard
data type = 12
interleave = bil
byte order = 0
data ignore value = 65535
wavelength units = Nanometers
bbl = {{{good}}}
wavelength = {{{", ".join(map(str, waves))}}}
""")
    usable = np.array([k not in noise for k in range(bands)])
    read = cube.astype(float)
    read[(cube == 65535).any(-1)] = np.nan
    mean = lambda low, high: read[..., usable & (waves >= low) & (waves <= high)].mean(-1)
    near_red, red = mean(750, 800), mean(650, 680)
    index = (near_red - red) / (near_red + red)
    values, answer, gaps = [], [], []
    for row, column in np.ndindex(index.shape):
        item, v = f"{column},{row}", index[row, column]
        if not np.isfinite(v):
            gaps.append({"item": item, "name": "index", "reasons": ["not-stated", "unclear"]})
        elif v > 0.63:
            answer.append(item)
            values.append({"item": item, "name": "index", "value": float(v), "tolerance": near(v, 1e-3),
                           "places": [{"file": "field.img", "at": [column, row], "map": "index"}]})
    items = [f"{column},{row}" for row, column in np.ndindex(index.shape)]
    return {"answer": answer, "items": items, "gaps": gaps, "values": values, "maps": {"index": grid(index)}}


def missing_samples():
    width, height = 64, 48
    random = np.random.default_rng(88)
    y, x = np.mgrid[0:height, 0:width]
    surface = 14 + 5 * np.sin(x / 11) + 3 * np.cos(y / 7) + ndimage.gaussian_filter(random.normal(0, 6, (height, width)), 2)
    surface = surface.astype("<f4")
    stored = surface.copy()
    for column, row in ((12, 9), (40, 31), (55, 4)):
        stored[row, column] = np.nan
    for column, row in ((22, 17), (23, 17), (22, 18), (23, 18), (3, 44)):
        stored[row, column] = -9999
    stored[26, 50] = 0  # Zero degrees is a value.
    tags = TiffImagePlugin.ImageFileDirectory_v2()
    tags[42113] = "-9999"
    tags.tagtype[42113] = 2
    tags[270] = "Soil temperature in degrees Celsius"
    Image.fromarray(stored).save(folder / "soil.tif", compression="tiff_deflate", tiffinfo=tags)
    read = np.asarray(Image.open(folder / "soil.tif"), dtype=float).copy()
    read[read == -9999] = np.nan
    lost = [f"{column},{row}" for row, column in np.argwhere(np.isnan(read))]
    values, gaps = [], []
    for item, (column, row) in {"S1": (10, 10), "S2": (40, 31), "S3": (50, 26), "S4": (22, 18), "S5": (60, 40)}.items():
        v = read[row, column]
        if np.isnan(v):
            gaps.append({"item": item, "name": "temperature", "reasons": ["not-stated", "unclear"]})
        else:
            values.append({"item": item, "name": "temperature", "value": float(v), "tolerance": 0.006, "unit": "°C",
                           "places": [{"file": "soil.tif", "at": [column, row], "map": "temperature"}]})
    items = ["S1", "S2", "S3", "S4", "S5", *[f"{i},{j}" for j in range(height) for i in range(width)]]
    return {"answer": lost, "items": items, "gaps": gaps, "values": values, "maps": {"temperature": grid(read)}}


def bead_stack():
    width, height, slices, step = 96, 80, 11, 0.35
    random = np.random.default_rng(62)
    y, x = np.mgrid[0:height, 0:width]
    beads = {"1": (18, 20, 3, 900), "2": (47, 14, 7, 1400), "3": (76, 33, 5, 700), "4": (29, 58, 1, 1100), "5": (66, 63, 8, 1250)}
    red_only = "3"
    pages = np.zeros((2, slices, height, width))
    for name, (cx, cy, focus, bright) in beads.items():
        for channel in range(2):
            if channel == 1 and name == red_only:
                continue
            for z in range(slices):
                best = focus if channel == 1 else (focus + 2) % slices
                wide = 1.4 + 0.55 * abs(z - best)
                pages[channel, z] += bright * (1.4 / wide) ** 2 * np.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * wide**2))
    pages = np.clip(pages + 120 + random.normal(0, 4, pages.shape), 0, 65535).round().astype("<u2")
    xml = f"""<?xml version="1.0" encoding="UTF-8"?><OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2016-06"><Image ID="Image:0" Name="beads"><Pixels ID="Pixels:0" DimensionOrder="XYZCT" Type="uint16" SizeX="{width}" SizeY="{height}" SizeZ="{slices}" SizeC="2" SizeT="1" PhysicalSizeX="0.2" PhysicalSizeXUnit="µm" PhysicalSizeY="0.2" PhysicalSizeYUnit="µm" PhysicalSizeZ="{step}" PhysicalSizeZUnit="µm"><Channel ID="Channel:0:0" Name="red" SamplesPerPixel="1"/><Channel ID="Channel:0:1" Name="green" SamplesPerPixel="1"/><TiffData/></Pixels></Image></OME>"""
    frames = [Image.fromarray(page) for page in pages.reshape(-1, height, width)]
    tags = TiffImagePlugin.ImageFileDirectory_v2()
    tags[270] = xml.encode("utf-8")
    tags.tagtype[270] = 2
    frames[0].save(folder / "beads.ome.tif", save_all=True, append_images=frames[1:], compression="tiff_deflate", tiffinfo=tags)
    book = Image.open(folder / "beads.ome.tif")
    read = []
    for index in range(book.n_frames):
        book.seek(index)
        read.append(np.asarray(book, dtype=float))
    green = np.array(read).reshape(2, slices, height, width)[1]
    values, gaps, maps, depths = [], [], {}, {}
    for name, (cx, cy, _, _) in beads.items():
        item = f"bead {name}"
        near_bead = green[:, cy - 3:cy + 4, cx - 3:cx + 4]
        if name == red_only:
            gaps.append({"item": item, "name": "depth", "reasons": ["not-stated", "unclear"]})
            gaps.append({"item": item, "name": "brightness", "reasons": ["not-stated", "unclear"], "optional": True})
            continue
        z = int(near_bead.max((1, 2)).argmax())
        maps[f"green {z}"] = grid(green[z])
        depths[item] = z * step
        place = {"file": "beads.ome.tif", "at": [cx, cy], "frame": z, "map": f"green {z}"}
        values.append({"item": item, "name": "depth", "value": round(z * step, 6), "tolerance": 0.001, "unit": "µm", "places": [place]})
        values.append({"item": item, "name": "brightness", "value": float(near_bead[z].max()), "tolerance": 0.5, "places": [place]})
    return {"answer": [max(depths, key=depths.get)], "items": [f"bead {n}" for n in beads], "gaps": gaps, "values": values, "maps": maps}


makers = {
    "raman-wood": raman_wood, "raman-stage": raman_stage, "height-region": height_region, "scan-direction": scan_direction,
    "field-cube": field_cube, "missing-samples": missing_samples, "bead-stack": bead_stack,
}
truth = makers[task]()
if task in credits:
    (folder / "CREDIT.txt").write_text(credits[task])
print(json.dumps(truth, allow_nan=False))
