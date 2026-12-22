"""Read the files of write.ts with rasterio, tifffile, zarr and ome-types, and compare every sample.

Run by hand, never in CI:
    node tests/writers-oracle/write.ts <folder>
    python -I tests/writers-oracle/read.py <folder> tests/writers-oracle/expected.json
    npx biome check --write tests/writers-oracle
Without the second path, the files are checked and nothing is written.
"""
import json
import os
import struct
import sys
import warnings

import lxml.etree
import numpy as np
import ome_types
import rasterio
import tifffile
import zarr
from rasterio.crs import CRS

warnings.filterwarnings("ignore")
folder = sys.argv[1]
problems = []


def check(name, what, passed, detail=""):
    if not passed:
        problems.append(name)
        print("FAILED", name, what, detail)


def same(a, b):
    a, b = np.asarray(a), np.asarray(b)
    return a.dtype == b.dtype and a.shape == b.shape and np.array_equal(a, b, equal_nan=a.dtype.kind == "f")


def number(value):
    return float("nan") if value == "NaN" else value


def on_channel_axis(level, order):
    """Channels of a pixel follow the time axis. Existing channels are split into them."""
    if "c" not in order:
        return np.moveaxis(level, -1, order.index("t") + 1 if "t" in order else 0)
    at = order.index("c")
    level = np.moveaxis(level, -1, at + 1)
    return level.reshape(*level.shape[:at], -1, *level.shape[at + 2 :])


def smaller(level, image):
    """Our rule, written a second time: the mean of the samples that are there, 2 x 2."""
    marker = number((image.get("missing") or [None])[0])
    height, width, channels = level.shape
    if image["kind"] == "labels":
        return level[::2, ::2]
    rows, columns = (height + 1) // 2, (width + 1) // 2
    total = np.zeros((rows, columns, channels))
    count = np.zeros((rows, columns, channels))
    weights = np.ones(level.shape)
    values = level.astype(np.float64)
    if image["kind"] == "color" and channels == 4:
        weights[..., :3] = values[..., 3:]
    elif marker is not None:
        weights = np.where(np.isnan(values) | (values == marker), 0.0, 1.0)
    elif level.dtype.kind == "f":
        weights = np.where(np.isnan(values), 0.0, 1.0)
    values = np.nan_to_num(values, nan=0.0, posinf=np.inf, neginf=-np.inf)
    for dy in (0, 1):
        for dx in (0, 1):
            part = (values * weights)[dy::2, dx::2]
            total[: part.shape[0], : part.shape[1]] += part
            count[: part.shape[0], : part.shape[1]] += weights[dy::2, dx::2]
    with np.errstate(all="ignore"):
        mean = total / count
    if level.dtype.kind != "f":
        mean = np.floor(mean + 0.5)
    empty = count == 0
    if image["kind"] == "color":
        plain = smaller(level, {"kind": "values"})
        mean = np.where(empty, plain, mean)
    elif marker is not None:
        near = marker + 1 if level.dtype.kind != "f" else marker * (1 - 2.0**-23)
        mean = np.where(~empty & (mean == marker), near, mean)
        mean = np.where(empty, marker, mean)
    return mean.astype(level.dtype)


def directories(path):
    """Position, size and tile tables of each directory, read without any TIFF library."""
    data = open(path, "rb").read()
    big = data[2] == 43
    size, count_code, entry, code = (8, "<Q", 20, "<Q") if big else (4, "<H", 12, "<I")
    at = struct.unpack_from(code, data, 8 if big else 4)[0]
    result = []
    while at:
        number_of_fields = struct.unpack_from(count_code, data, at)[0]
        start = at + struct.calcsize(count_code)
        fields = {}
        order = []
        for i in range(number_of_fields):
            tag, kind = struct.unpack_from("<HH", data, start + i * entry)
            order.append(tag)
            count = struct.unpack_from(code, data, start + i * entry + 4)[0]
            form = {1: "B", 2: "s", 3: "H", 4: "I", 5: "II", 12: "d", 16: "Q"}[kind]
            total = struct.calcsize("<" + form) * count
            place = start + i * entry + 4 + size
            if total > size:
                place = struct.unpack_from(code, data, place)[0]
            fields[tag] = struct.unpack_from(f"<{count}s" if kind == 2 else f"<{count * len(form)}{form[0]}", data, place)
        result.append({"at": at, "fields": fields, "sorted": order == sorted(order)})
        at = struct.unpack_from(code, data, start + number_of_fields * entry)[0]
    return big, result, len(data)


def cog_errors(path):
    """The rules of GDAL's validate_cloud_optimized_geotiff.py, from its description."""
    big, found, length = directories(path)
    errors = []
    if found[0]["at"] != (16 if big else 8):
        errors.append("the first directory is not right after the header")
    if any(not d["sorted"] for d in found):
        errors.append("fields are not sorted")
    places = [d["at"] for d in found]
    if places != sorted(places):
        errors.append("directories are not in order")
    widths = [d["fields"][256][0] for d in found]
    heights = [d["fields"][257][0] for d in found]
    if any(b > a for a, b in zip(widths, widths[1:])) or any(b > a for a, b in zip(heights, heights[1:])):
        errors.append("overviews do not get smaller")
    if any(d["fields"][254][0] != (1 if i else 0) for i, d in enumerate(found)):
        errors.append("overviews are not marked as reduced images")
    if any(322 not in d["fields"] for d in found):
        errors.append("not in tiles")
    if max(widths[-1], heights[-1]) > 512:
        errors.append("the last overview is too large")
    first = [d["fields"][324][0] for d in found]
    if any(a < b for a, b in zip(first, first[1:])):
        errors.append("the data of a smaller overview does not come first")
    if min(first) <= places[-1]:
        errors.append("data before the last directory")
    # Stricter than GDAL: every tile of a level comes before every tile of the next larger one.
    last = 0
    for d in reversed(found):
        for start, bytes_ in zip(d["fields"][324], d["fields"][325]):
            if start < last:
                errors.append("tiles overlap or are out of order")
            last = start + bytes_
    if last != length:
        errors.append("bytes after the last tile")
    return errors


schema = lxml.etree.XMLSchema(
    lxml.etree.parse(os.path.join(os.path.dirname(ome_types.__file__), "ome-2016-06.xsd"))
)
expected = {}
for case in json.load(open(f"{folder}/cases.json")):
    name, image, path = case["name"], case["image"], f"{folder}/{case['path']}"
    axes = image.get("axes") or []
    lengths = [axis["length"] for axis in axes]
    height, width, channels = image["height"], image["width"], image["channels"]
    want = np.fromfile(f"{folder}/{name}.bin", image["type"]).reshape(*lengths, height, width, channels)
    markers = [number(value) for value in image.get("missing") or []]
    facts = {"sha256": case["sha256"]}

    if case["format"] == "npy":
        got = np.load(path)
        check(name, "values", same(got, want if channels > 1 else want[..., 0]))
        facts.update(shape=got.shape, dtype=got.dtype.str)

    if case["format"] in ("tiff", "cog"):
        pages = want.reshape(-1, height, width, channels)
        with tifffile.TiffFile(path) as file:
            check(name, "pages", case["format"] == "cog" or len(file.pages) == len(pages))
            for index, page in enumerate(pages):
                got = file.pages[index].asarray()
                check(name, f"tifffile page {index}", same(got.reshape(page.shape), page))
            if image["kind"] == "color":
                check(name, "color", file.pages[0].photometric.name == "RGB")
                check(name, "alpha", channels == 3 or [int(v) for v in file.pages[0].extrasamples] == [2])
        with rasterio.open(path) as file:
            got = np.moveaxis(file.read(), 0, -1)
            check(name, "rasterio", same(got, pages[0]))
            place, system = image["place"], image.get("coordinateSystem") or {}
            pixels = place["space"] in ("pixels", "µm")
            transform = [1, 0, 0, 0, 1, 0] if pixels else [place["stepX"], 0, place["x"], 0, place["stepY"], place["y"]]
            check(name, "position", np.allclose(list(file.transform)[:6], transform, rtol=1e-15, atol=0), file.transform)
            crs = None
            if "wkt" in system:
                text = system["wkt"]
                crs = CRS.from_epsg(4269) if text.startswith("COMPD") else CRS.from_wkt(text)
            elif place["space"].startswith("EPSG"):
                crs = CRS.from_string(place["space"])
            check(name, "coordinate system", file.crs == crs, file.crs)
            nodata = file.nodata
            check(name, "missing", (nodata is None) == (not markers) and (not markers or nodata == markers[0] or np.isnan([nodata, markers[0]]).all()), nodata)
            tags = file.tags()
            check(name, "description", tags.get("TIFFTAG_IMAGEDESCRIPTION") == image.get("description"), tags)
            facts.update(
                shape=got.shape,
                dtype=got.dtype.str,
                transform=list(file.transform)[:6],
                epsg=file.crs.to_epsg() if file.crs else None,
                nodata=None if nodata is None else "NaN" if np.isnan(nodata) else nodata,
            )
            if place["space"] == "µm":
                x, y = (10_000 / float(tags[f"TIFFTAG_{axis}RESOLUTION"]) for axis in "XY")
                check(name, "pixel size", np.allclose([x, y], [place["stepX"], place["stepY"]], rtol=1e-6), (x, y))
                with tifffile.TiffFile(path) as exact:
                    ratios = [exact.pages[0].tags[tag].value for tag in (282, 283)]
                    sizes = [10_000 * b / a for a, b in ratios]
                check(name, "exact pixel size", np.allclose(sizes, [place["stepX"], place["stepY"]], rtol=1e-12), sizes)
                facts["micrometers"] = sizes
            overviews = file.overviews(1)
        if case["format"] == "cog":
            errors = cog_errors(path)
            check(name, "COG rules", not errors, errors)
            level, shapes = pages[0], []
            for index in range(len(overviews)):
                level = smaller(level, image)
                with rasterio.open(path, overview_level=index) as file:
                    got = np.moveaxis(file.read(), 0, -1)
                check(name, f"overview {index}", same(got, level), (got.shape, level.shape))
                shapes.append(got.shape[:2])
            check(name, "levels", max(level.shape[:2]) <= case["tile"], level.shape)
            facts["overviews"] = shapes

    if case["format"] == "ome-tiff":
        with tifffile.TiffFile(path) as file:
            text = file.ome_metadata
            series = file.series[0]
            got = series.asarray()
            check(name, "OME-XML", file.is_ome and schema.validate(lxml.etree.fromstring(text.encode())), schema.error_log)
            # tifffile leaves out axes of one plane.
            kept = [axis for axis in axes if axis["length"] > 1]
            samples = want.reshape(*[axis["length"] for axis in kept], height, width, *([channels] if channels > 1 else []))
            check(name, "values", same(got, samples), (got.shape, got.dtype))
            letters = "".join(axis["name"].upper() for axis in kept) + "YX" + ("S" if channels > 1 else "")
            check(name, "axes", series.axes == letters, series.axes)
            facts.update(axes=series.axes, shape=got.shape, dtype=got.dtype.str)
        ome = ome_types.from_tiff(path)
        found = ome.images[0]
        pixels = found.pixels
        by_name = {axis["name"]: axis for axis in axes}
        check(name, "ome-types description", found.description == image.get("description"), found.description)
        check(name, "ome-types channels", [c.name for c in pixels.channels] == (by_name.get("c", {}).get("labels") or [None] * by_name.get("c", {"length": 1})["length"]))
        size = image.get("pixelSize") or ({"x": image["place"]["stepX"], "y": image["place"]["stepY"], "unit": "µm"} if image["place"]["space"] == "µm" else {})
        check(name, "ome-types sizes", (pixels.physical_size_x, pixels.physical_size_y) == (size.get("x"), size.get("y")))
        check(name, "ome-types unit", not size or pixels.physical_size_x_unit.value == size["unit"])
        check(name, "ome-types z", pixels.physical_size_z == by_name.get("z", {}).get("step"))
        check(name, "ome-types t", pixels.time_increment == by_name.get("t", {}).get("step"))
        facts.update(sizes=[pixels.physical_size_x, pixels.physical_size_y, pixels.physical_size_z])

    if case["format"] == "ome-zarr":
        group = zarr.open_group(path, mode="r")
        ome = group.attrs["ome"]
        levels = ome["multiscales"][0]
        # Channels of a pixel stand on the channel axis.
        order = [n for n in "tcz" if n in [axis["name"] for axis in axes]]
        level = np.transpose(want, [[axis["name"] for axis in axes].index(n) for n in order] + list(range(len(axes), len(axes) + 3)))
        names = [axis["name"] for axis in levels["axes"]]
        check(name, "axes", names == [n for n in "tcz" if n in order or (n == "c" and channels > 1)] + ["y", "x"], names)
        shapes = []
        for index, dataset in enumerate(levels["datasets"]):
            array = group[dataset["path"]]
            if index:
                planes = level.reshape(-1, *level.shape[-3:])
                level = np.stack([smaller(plane, image) for plane in planes]).reshape(*level.shape[:-3], *smaller(planes[0], image).shape)
            check(name, f"level {index}", same(array[:], on_channel_axis(level, order) if channels > 1 else level[..., 0]), array.shape)
            check(name, "names", list(array.metadata.dimension_names) == names)
            check(name, "fill", np.array_equal(array.fill_value, markers[0] if markers else 0, equal_nan=image["type"].startswith("float")))
            shapes.append(array.shape)
            scale, translation = (step[kind] for step, kind in zip(dataset["coordinateTransformations"], ("scale", "translation")))
            step = [image["place"]["stepY"], image["place"]["stepX"]]
            start = [image["place"]["y"], image["place"]["x"]]
            unit = image["place"]["space"] == "µm"
            check(name, "scale", np.allclose(scale[-2:], [v * 2**index for v in step]), scale)
            middle = [(s if unit else -0.5) + v * 2**index / 2 for s, v in zip(start, step)]
            check(name, "position", np.allclose(translation[-2:], middle), (translation, middle))
        facts.update(axes=names, shapes=shapes, dtype=array.dtype.str, units=[axis.get("unit") for axis in levels["axes"]], scale=levels["datasets"][0]["coordinateTransformations"][0]["scale"])

    expected[name] = facts

print(len(expected), "cases,", len(problems), "problems")
if len(sys.argv) > 2 and not problems:
    lines = ",\n".join(f" {json.dumps(name)}: {json.dumps(facts, ensure_ascii=False)}" for name, facts in expected.items())
    open(sys.argv[2], "w").write("{\n" + lines + "\n}\n")
sys.exit(bool(problems))
