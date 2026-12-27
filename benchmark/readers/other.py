"""The other side of compare.ts: opens a file with readers that share no code with PureJsImage.

It reads one JSON request per line, {"path", "turn", "dump"}, and answers each with one line. `turn` picks the
first, second or third reader for the format. The samples go to the file `dump`, little-endian, one window after
the other. Run it with `python -I`. `--versions` prints the versions of all readers.
"""
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import warnings
from importlib.metadata import version

import numpy as np

# At most this many samples of one image, and this many images of one file.
SAMPLES = 24_000_000
IMAGES = 24
# A window is read in one call on our side, which stops at 64 MiB.
WINDOW = 6_000_000
PACKAGES = (
    "aicspylibczi asdf astropy eccodes fabio h5py hdf5plugin igor2 imagecodecs mrcfile nd2 netCDF4 nibabel numpy"
    " openslide-bin pillow pydicom pynrrd rasterio rosettasciio scipy surfacetopography tifffile xisf zarr"
).split()


class Refused(Exception):
    pass


def tool(*command, stdin=None):
    done = subprocess.run(command, input=stdin, capture_output=True, timeout=120, check=False)
    if done.returncode:
        # FFmpeg names places in its memory. They change with each run and would count as news.
        text = re.sub(r" @ 0x[0-9a-f]+", "", done.stderr.decode("utf8", "replace")).strip()
        raise Refused(text[-300:] or f"exit code {done.returncode}")
    return done.stdout


# ---- windows of an array -------------------------------------------------------------------------------------


def some(length, count):
    """The first, the last and evenly spaced positions between them."""
    if length <= count:
        return list(range(length))
    return sorted({round(i * (length - 1) / (count - 1)) for i in range(count)})


def spans(length, size):
    """Start and length of the windows along one side: all of it, or its two ends and its middle."""
    if length <= size:
        return [(0, length)]
    if length <= 3 * size:
        return [(at, min(size, length - at)) for at in range(0, length, size)]
    return [(0, size), ((length - size) // 2, size), (length - size, size)]


def windows(shape, dims, whole=False):
    """Windows of an array with its last two axes down and across. Colors stay together as a last axis."""
    color = dims[-1] == "sample"
    plane = 3 if color else 2
    *outer, h, w = shape[:-1] if color else shape
    n = shape[-1] if color else 1
    whole = whole or h * w * n <= WINDOW
    side = int((WINDOW / n / 4) ** 0.5)
    planes = max(3, SAMPLES // max(1, h * w * n)) if whole else 2
    each = [some(length, max(2, round(planes ** (1 / max(1, len(outer)))))) for length in outer]
    if np.prod(outer, dtype=np.int64) <= planes:
        each = [range(length) for length in outer]
    names = dims[: len(dims) - plane]
    index = np.stack(np.meshgrid(*each, indexing="ij"), -1).reshape(-1, len(outer)) if outer else [()]
    for at in index:
        for y, height in [(0, h)] if whole else spans(h, side):
            for x, width in [(0, w)] if whole else spans(w, side):
                yield dict(zip(names, map(int, at))), x, y, width, height


class Answer:
    def __init__(self, dump):
        self.dump = open(dump, "wb")
        self.images = []
        self.facts = {}
        self.more = 0
        self.orientation = None

    def picture(self, data, frame=0, **facts):
        """Add a picture in one window: rows, columns and colors. The other side turns it upright."""
        if data.ndim == 3 and data.shape[2] == 1:
            data = data[..., 0]
        dims = "yx" if data.ndim == 2 else ["y", "x", "sample"]
        self.put(data, dims, whole=data.nbytes <= 60_000_000 or data.ndim == 3, frame=frame, orientation=self.orientation, **facts)

    def put(self, data, dims, name=None, whole=False, **facts):
        """Add one image. `data` can be any array with a shape, a dtype and numpy slices."""
        shape = tuple(int(n) for n in data.shape)
        if not shape or 0 in shape:
            return
        dims = list(dims)
        if getattr(data, "dtype", np.dtype("u1")).kind == "c":
            # The real and the imaginary part of a number are two samples.
            data = np.asarray(data)
            data, dims = np.stack([data.real, data.imag], -1), [*dims, "sample"]
            shape = data.shape
        if len(dims) != len(shape):
            raise ValueError(f"{dims} does not fit {shape}")
        if len(self.images) >= IMAGES:
            self.more += 1
            return
        line = len(shape) == 1
        parts = []
        kind = None
        for at, x, y, w, h in windows((1, *shape) if line else shape, ["row", *dims] if line else dims, whole):
            pick = (slice(x, x + w),) if line else (*at.values(), slice(y, y + h), slice(x, x + w))
            block = np.asarray(data[pick])
            if block.dtype.kind == "b":
                block = block.astype(np.uint8)
            if facts.get("unsigned") and block.dtype.kind == "i":
                block = block.view(block.dtype.str.replace("i", "u"))
            kind = block.dtype
            parts.append(dict(at=at, x=x, y=y, width=w, height=h, offset=self.dump.tell()))
            self.dump.write(block.astype(kind.newbyteorder("<")).tobytes())
        image = dict(name=name, dims=dims, shape=shape, type=kind.name, parts=parts)
        self.images.append(image | {key: value for key, value in facts.items() if value is not None})


# ---- pictures ------------------------------------------------------------------------------------------------


def head(path, size=4096):
    with open(path, "rb") as file:
        return file.read(size)


def in_srgb(data, gamma, chromaticity):
    """The colors of a PNG that has a gamma and no profile, as section 13.13 of the PNG specification describes.

    Without a gamma the numbers have the curve of sRGB and other primaries.
    """
    if not chromaticity and (not gamma or abs(gamma * 2.2 - 1) <= 0.05):
        return data
    top = np.iinfo(data.dtype).max
    color = data[..., :3] if data.ndim == 3 and data.shape[2] > 2 else data[..., :1] if data.ndim == 3 else data
    part = color / top
    light = part ** (1 / gamma) if gamma else np.where(part <= 0.04045, part / 12.92, ((part + 0.055) / 1.055) ** 2.4)
    if chromaticity and data.ndim == 3 and data.shape[2] > 2:
        def space(wx, wy, *primaries):
            corners = np.array([[x / y, 1, (1 - x - y) / y] for x, y in np.reshape(primaries, (3, 2))]).T
            white = np.array([wx / wy, 1, (1 - wx - wy) / wy])
            return corners * np.linalg.solve(corners, white), white

        bradford = np.array([[0.8951, 0.2664, -0.1614], [-0.7502, 1.7135, 0.0367], [0.0389, -0.0685, 1.0296]])
        source, white = space(*chromaticity)
        target, screen = space(0.3127, 0.329, 0.64, 0.33, 0.3, 0.6, 0.15, 0.06)
        adapt = np.linalg.inv(bradford) @ np.diag((bradford @ screen) / (bradford @ white)) @ bradford
        light = np.clip(light @ (np.linalg.inv(target) @ adapt @ source).T, 0, 1)
    shown = np.where(light <= 0.0031308, light * 12.92, 1.055 * light ** (1 / 2.4) - 0.055)
    made = data.copy()
    target = made[..., : color.shape[-1]] if data.ndim == 3 else made
    target[...] = np.floor(shown * top + 0.5)
    return made


def pillow(path, out):
    """Pillow, which uses libjpeg-turbo, libwebp, libavif and OpenJPEG for these formats."""
    from PIL import Image

    Image.MAX_IMAGE_PIXELS = 400_000_000
    with Image.open(path) as image:
        frames = getattr(image, "n_frames", 1)
        # A PNG can have a picture for old programs that is not part of its animation.
        extra = 1 if image.info.get("default_image") else 0
        frames -= extra
        kind = image.format
        if kind == "TIFF":
            # Pillow turns these pictures itself.
            out.orientation = None
        out.facts |= dict(width=image.width, height=image.height, pages=frames)
        out.facts["orientation"] = image.getexif().get(274)
        for at in some(frames, 3):
            image.seek(at + extra)
            mode = image.mode
            picture = image
            if mode == "P" or "transparency" in image.info:
                picture = image.convert("RGBA" if "transparency" in image.info or kind == "GIF" else "RGB")
            elif mode in ("CMYK", "YCbCr", "LAB", "PA", "La", "RGBa", "HSV"):
                picture = image.convert("RGBA" if mode in ("PA", "La", "RGBa") else "RGB")
            elif mode == "1":
                picture = image.convert("L")
            data = np.array(picture)
            tolerance = None
            # Our gray samples keep their gamma.
            if kind == "PNG" and mode in ("RGB", "RGBA", "P", "LA") and not {"icc_profile", "srgb"} & set(image.info):
                shown = in_srgb(data, gamma, image.info.get("chromaticity")) if (gamma := image.info.get("gamma")) else data
                data, tolerance = shown, None if shown is data else 1
            out.picture(data, at, tolerance=tolerance)


def av1_bits(path):
    """The bit depth in the first AV1 configuration of a file."""
    data = head(path, 1 << 20)
    flags = data[data.index(b"av1C") + 6]
    return (12 if flags & 32 else 10) if flags & 64 else 8


def nclx(path):
    """The primaries and the curve of the colors in an AVIF or HEIC file, as numbers of ITU-T H.273."""
    data = head(path, 1 << 20)
    at = data.find(b"colrnclx")
    return struct.unpack(">HH", data[at + 8 : at + 12]) if at > 0 else (2, 2)


WIDE = {9: (0.3127, 0.329, 0.708, 0.292, 0.17, 0.797, 0.131, 0.046), 12: (0.3127, 0.329, 0.68, 0.32, 0.265, 0.69, 0.15, 0.06)}


def codec(name, **options):
    def read(path, out):
        import imagecodecs

        with open(path, "rb") as file:
            data = getattr(imagecodecs, name + "_decode")(file.read(), **options)
        bits = av1_bits(path) if name == "avif" and data.dtype == np.uint16 else 16
        gray = data.ndim == 2
        if bits < 16 and not gray:
            top = (1 << bits) - 1
            data = ((data.astype(np.uint32) * 65535 * 2 + top) // (2 * top)).astype(np.uint16)
        if data.ndim == 2 or data.ndim == 3 and data.shape[2] in (1, 2, 3, 4):
            data = data[None]
        elif data.ndim != 4:
            raise Refused(f"unexpected shape {data.shape}")
        out.facts |= dict(pages=len(data), width=data.shape[2], height=data.shape[1])
        primaries, curve = nclx(path) if name == "avif" else (2, 2)
        wide = WIDE.get(primaries) if curve in (8, 13) and not gray else None
        for at in some(len(data), 3):
            out.picture(in_srgb(data[at], 1 if wide and curve == 8 else None, wide), at, step=((1 << bits) - 1) / 255 if gray and data.dtype == np.uint16 else None)

    read.__name__ = " ".join(["imagecodecs", name, *options.values()][:3])
    return read


def ffprobe(path):
    text = tool("ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,width,height,pix_fmt",
                "-of", "json", "file:" + path)
    streams = json.loads(text).get("streams")
    if not streams or not streams[0].get("width"):
        raise Refused("ffprobe found no picture")
    return streams[0]


def jfif(planes, width, height, layout):
    """RGB of the planes of a JPEG. Colors between the samples are interpolated with weights of 3 and 1."""
    wide, high = (width, height) if layout == "yuvj444p" else ((width + 1) // 2, (height + 1) // 2 if layout == "yuvj420p" else height)
    y = planes[: width * height].reshape(height, width).astype(float)
    colors = []
    for data in np.split(planes[width * height :], 2):
        part = data.reshape(high, wide).astype(int)
        if layout == "yuvj420p":
            edge = np.pad(part, ((1, 1), (0, 0)), "edge")
            part = np.stack([3 * part + edge[:-2], 3 * part + edge[2:]], 1).reshape(-1, wide)[:height]
        if layout != "yuvj444p":
            edge = np.pad(part, ((0, 0), (1, 1)), "edge")
            left, right = 3 * part + edge[:, :-2], 3 * part + edge[:, 2:]
            both = [(left + 8) >> 4, (right + 7) >> 4] if layout == "yuvj420p" else [(left + 1) >> 2, (right + 2) >> 2]
            part = np.stack(both, 2).reshape(len(part), -1)[:, :width]
        colors.append(part - 128.0)
    blue, red = colors
    made = np.stack([y + 1.402 * red, y - 0.344136 * blue - 0.714136 * red, y + 1.772 * blue], 2)
    return np.clip(np.floor(made + 0.5), 0, 255).astype(np.uint8)


def ffmpeg(path, out):
    """FFmpeg has decoders of its own for JPEG, PNG, GIF, WebP, JPEG 2000, BMP, TGA, QOI, PNM, HDR and EXR."""
    stream = ffprobe(path)
    width, height, layout = stream["width"], stream["height"], stream.get("pix_fmt", "unknown")
    if stream["codec_name"] == "mjpeg" and layout in ("yuvj420p", "yuvj422p", "yuvj444p"):
        planes = tool("ffmpeg", "-v", "error", "-xerror", "-noautorotate", "-i", "file:" + path, "-frames:v", "1",
                      "-f", "rawvideo", "-pix_fmt", layout, "-")
        out.facts |= dict(width=width, height=height)
        out.picture(jfif(np.frombuffer(planes, "u1"), width, height, layout))
        return
    if width * height > 100_000_000:
        raise Refused("too large for this comparison")
    deep = re.search(r"(9|1[0-6]|48|64)(le|be)?$", layout) and not layout.startswith(("yuvj", "nv", "bgr5", "rgb5"))
    floats = "f32" in layout
    gray = layout.startswith(("gray", "ya", "mono"))
    want = "gbrpf32le" if floats else "gray16le" if gray and deep else "gray" if gray and layout[:2] != "ya" else (
        "rgba64le" if deep else "rgba")
    raw = tool("ffmpeg", "-v", "error", "-xerror", "-noautorotate", "-i", "file:" + path, "-frames:v", "1", "-sws_flags",
               "accurate_rnd+full_chroma_int+full_chroma_inp+bilinear", "-f", "rawvideo", "-pix_fmt", want, "-")
    data = np.frombuffer(raw, "<f4" if floats else "<u2" if deep else "u1")
    if floats:
        data = data.reshape(3, height, width)[[2, 0, 1]].transpose(1, 2, 0)
    else:
        data = data.reshape((height, width) if want.startswith("gray") else (height, width, 4))
    out.facts |= dict(width=width, height=height)
    out.picture(data)


def magick(path, out):
    """ImageMagick. It has code of its own for BMP, TGA, PSD, PNM, HDR, ICO, GIF and QOI."""
    kind = FORMATS.get(sniff(path), {}).get("magick")
    if not kind:
        raise Refused("ImageMagick is not used for this format")
    limits = ("-limit", "memory", "1GiB", "-limit", "map", "2GiB", "-limit", "disk", "0", "-limit", "time", "60")
    source = f"{kind}:{path}"
    lines = tool("magick", *limits, source, "-format", "%w %h %z %n %A\n", "info:-").decode().strip().split("\n")
    width, height, bits, pages, _ = lines[0].split()
    width, height, bits = int(width), int(height), int(bits)
    out.facts |= dict(width=width, height=height, pages=int(pages))
    if kind == "hdr":
        raise Refused("ImageMagick rounds these samples")
    depth = 16 if bits > 8 else 8
    # The first picture of a GIF can be smaller than its canvas.
    whole = ("-coalesce", "-delete", "1--1") if kind == "gif" else ()
    raw = tool("magick", *limits, source if whole else source + "[0]", *whole, "-depth", str(depth), "-endian", "LSB", "rgba:-")
    data = np.frombuffer(raw, "<u2" if depth == 16 else "u1").reshape(-1, width if not whole else len(raw) // height // 4, 4)
    if kind == "heic" and depth == 8:
        # Our HEIC decoder gives sRGB, and most phones store Display P3.
        try:
            profile = tool("magick", *limits, source + "[0]", "icc:-")
        except Refused:
            profile = b""
        if profile:
            import io
            from PIL import Image, ImageCms

            colors = ImageCms.profileToProfile(Image.fromarray(data[..., :3]), ImageCms.ImageCmsProfile(io.BytesIO(profile)), ImageCms.createProfile("sRGB"))
            data = np.dstack([np.asarray(colors), data[..., 3]])
    out.picture(data)


def netpbm(path, out):
    """A short reader of its own, because Pillow and ImageMagick round some samples of a PNM file down."""
    top = 1
    with open(path, "rb") as file:
        data = file.read()
    kind = data[:2].decode("latin1")
    if kind == "P7":
        end = data.index(b"ENDHDR\n") + 7
        words = dict(line.split(None, 1) for line in data[3:end - 8].decode("latin1").splitlines()
                     if line and line[0] != "#" and " " in line)
        width, height, n, top = (int(words[key]) for key in ("WIDTH", "HEIGHT", "DEPTH", "MAXVAL"))
        samples = np.frombuffer(data, ">u2" if top > 255 else "u1", width * height * n, end)
    else:
        count = 2 if kind in ("P1", "P4") else 3
        fields, at = [], 2
        while len(fields) < count:
            match = re.compile(rb"(?:\s|#[^\r\n]*[\r\n])*([^\s#]+)").match(data, at)
            if not match:
                raise Refused("incomplete header")
            fields.append(match.group(1))
            at = match.end()
        at += 1
        width, height = int(fields[0]), int(fields[1])
        n = 3 if kind in ("P3", "P6", "PF") else 1
        top = int(fields[2]) if kind in ("P2", "P3", "P5", "P6") else 1
        if kind in ("PF", "Pf"):
            order = "<" if float(fields[2]) < 0 else ">"
            samples = np.frombuffer(data, order + "f4", width * height * n, at)
            samples = samples.reshape(height, width * n)[::-1]
        elif kind == "P4":
            rows = np.frombuffer(data, "u1", (width + 7) // 8 * height, at).reshape(height, -1)
            samples = 1 - np.unpackbits(rows, axis=1)[:, :width]
        elif kind in ("P5", "P6"):
            samples = np.frombuffer(data, ">u2" if top > 255 else "u1", width * height * n, at)
        else:
            text = re.sub(rb"#[^\r\n]*", b" ", data[at - 1:])
            digits = re.findall(rb"[01]", text) if kind == "P1" else text.split()
            samples = np.array(digits[: width * height * n], dtype=np.int64)
            if len(samples) < width * height * n:
                raise Refused("too few samples")
            samples = 1 - samples if kind == "P1" else samples
            samples = samples.astype("u2" if top > 255 else "u1")
    if not 0 < top < 65536:
        raise Refused(f"the largest value is {top}")
    data = samples.reshape((height, width) if n == 1 else (height, width, n))
    full = 65535 if top > 255 else 255
    if data.dtype.kind != "f" and top != full:
        # A picture has black at 0 and white at the largest number of the type.
        data = ((data.astype(np.uint32) * full * 2 + top) // (2 * top)).astype(np.uint16 if top > 255 else np.uint8)
    out.facts |= dict(width=width, height=height, pages=1)
    out.put(data, "yx" if n == 1 else ["y", "x", "sample"], frame=0)


# ---- measured data -------------------------------------------------------------------------------------------

LETTERS = dict(Y="y", X="x", Z="z", C="channel", T="time", S="sample", I="page", Q="other", L="wavelength", E="energy")


def tiff(path, out):
    import tifffile

    with tifffile.TiffFile(path) as file:
        first = file.pages.first
        out.facts |= dict(pages=len(file.pages), bits=first.bitspersample if isinstance(first.bitspersample, int) else None)
        out.facts["orientation"] = first.tags.valueof(274)
        for number, series in enumerate(file.series[:IMAGES]):
            tiff_series(series, number, out)


def tiff_series(series, number, out):
    """One series, with the colors that a picture shows. A palette becomes RGB and planes become pixels."""
    import tifffile
    import zarr

    page = series.keyframe
    dims = [LETTERS.get(letter, letter.lower()) for letter in series.axes]
    facts = dict(photometric=page.photometric.name, compression=page.compression.name, planar=page.planarconfig.name,
                 bits=page.bitspersample if isinstance(page.bitspersample, int) else None,
                 missing=page.tags.valueof(42113), orientation=page.tags.valueof(274), levels=len(series.levels))
    if series.size > 4 * SAMPLES:
        with series.aszarr(level=0) as store:
            data = zarr.open(store, mode="r")
            out.put(data if hasattr(data, "shape") else data["0"], dims, str(number), **facts)
        return
    data = series.asarray()
    photometric = page.photometric
    if photometric.name in ("SEPARATED", "YCBCR", "CIELAB") and page.compression.name != "JPEG" and data.dtype == np.uint8 and not page.extrasamples:
        raise Refused(f"tifffile does not turn {photometric.name} into RGB")
    if photometric == tifffile.PHOTOMETRIC.PALETTE and page.colormap is not None and dims[-1] == "x":
        table = np.asarray(page.colormap)
        # A picture has 8 bits for each color. libtiff cuts the 16 bits of the table off as well.
        data, dims = np.moveaxis(table[:, data] >> 8, 0, -1).astype(np.uint8), [*dims, "sample"]
        facts["bits"] = None
    if "sample" in dims and dims[-1] != "sample":
        at = dims.index("sample")
        data, dims = np.moveaxis(data, at, -1), [*dims[:at], *dims[at + 1:], "sample"]
    out.put(data, dims, str(number), **facts)


def gdal_picture(path, out):
    """All bands of the first image as one picture."""
    import rasterio

    with rasterio.open(path) as file:
        bits = file.tags(1, ns="IMAGE_STRUCTURE").get("NBITS")
        if file.count > 4 or file.width * file.height > 100_000_000:
            raise Refused("no picture")
        out.picture(np.moveaxis(file.read(), 0, -1), bits=int(bits) if bits else None)


def libtiff(path, out):
    """Baseline TIFF pictures through libtiff in Pillow, as RGB or gray."""
    pillow(path, out)


def hinted(value):
    """NetCDF-3 has no unsigned types. The attribute _Unsigned says that a signed type holds one."""
    return True if str(value).lower() == "true" else None


def positive(value, unsigned, kind):
    return value + 2 ** (8 * kind.itemsize) if unsigned and isinstance(value, int) and value < 0 else value


def hdf5(path, out):
    import h5py
    import hdf5plugin  # noqa: F401  registers filters

    def add(name, item):
        if not isinstance(item, h5py.Dataset) or item.dtype.kind not in "iufb" or not item.shape or item.size < 2:
            return
        attributes = item.attrs
        def value(*keys):
            for key in keys:
                if key in attributes:
                    found = np.asarray(attributes[key]).ravel()
                    if len(found) == 1:
                        return found[0].decode() if isinstance(found[0], bytes) else found[0].item() if hasattr(found[0], "item") else found[0]
        unsigned = hinted(value("_Unsigned"))
        # Imaris fills its pictures up to whole chunks. The real size is beside them.
        if item.ndim == 3 and "ImageSizeX" in item.parent.attrs:
            item = item[tuple(slice(int(b"".join(item.parent.attrs["ImageSize" + axis]))) for axis in "ZYX")]
        out.put(item, [f"axis{i}" for i in range(item.ndim)], "/" + name, scale=value("scale_factor") or 1, unsigned=unsigned,
                offset=value("add_offset"), unit=value("units", "unit"), missing=positive(value("_FillValue", "missing_value"), unsigned, item.dtype))

    with h5py.File(path, "r") as file:
        seen = []
        file.visititems(lambda name, item: seen.append((name, item)) if isinstance(item, h5py.Dataset) else None)
        # An H5OINA map stores its pixels as one long list.
        for name, item in seen if path.endswith(".h5oina") else []:
            header = file.get(f"{name.split('/Data/')[0]}/Header")
            if "/Data/" not in name or item.dtype.kind not in "iuf" or not header or "X Cells" not in header:
                continue
            across, down = (int(header[key][0]) for key in ("X Cells", "Y Cells"))
            if item.shape[0] == across * down:
                data = item[()].reshape(down, across, *item.shape[1:])
                data = data[..., 0] if data.shape[2:] == (1,) else data
                out.put(np.moveaxis(data, -1, 0) if data.ndim == 3 else data, ["part", "y", "x"][-data.ndim:], "/" + name)
        # A detector has its frames in other files. A square number of frames is a square scan.
        if "entry/instrument/detector" in file and "entry/data" in file:
            for name in list(file["entry/data"])[:1]:
                item = file["entry/data"].get(name)
                if item is not None and item.ndim == 3 and item.file.filename != path:
                    side = int(len(item) ** 0.5)
                    scan = [side, side] if side * side == len(item) else [len(item)]
                    out.put(item[()].reshape(*scan, *item.shape[1:]), [f"axis{i}" for i in range(len(scan) + 2)], name)
        if out.images:
            return
        # Pictures first, then the longest rows.
        for name, item in sorted(seen, key=lambda pair: (-min(pair[1].ndim, 2), pair[0])):
            add(name, item)


def netcdf(path, out):
    import netCDF4

    with netCDF4.Dataset(path) as file:
        file.set_auto_maskandscale(False)
        groups = [("", file)]
        while groups:
            prefix, group = groups.pop(0)
            groups += [(f"{prefix}/{key}", child) for key, child in group.groups.items()]
            for key, item in group.variables.items():
                if item.dtype is str or item.dtype.kind not in "iuf" or item.ndim < 2:
                    continue
                get = lambda name: getattr(item, name, None)
                plain = lambda value: value.item() if isinstance(value, np.generic) else value
                # MINC has its own attribute for the same thing.
                unsigned = hinted(get("_Unsigned")) or (get("signtype") == "unsigned" or None)
                out.put(item, [f"dim:{name}" for name in item.dimensions], f"{prefix}/{key}", unit=plain(get("units")),
                        scale=plain(get("scale_factor")) or 1, offset=plain(get("add_offset")), unsigned=unsigned,
                        missing=positive(plain(get("_FillValue") if get("_FillValue") is not None else get("missing_value")), unsigned, item.dtype))


def zarr_store(path, out):
    import zarr

    # A ZSpy file can be a zip archive.
    root = zarr.open(zarr.storage.ZipStore(path, mode="r") if os.path.isfile(path) else path, mode="r")
    arrays = [("", root)] if isinstance(root, zarr.Array) else sorted(root.members(max_depth=None))
    for name, item in arrays:
        if isinstance(item, zarr.Array) and item.dtype.kind in "iufb" and item.ndim:
            names = getattr(item.metadata, "dimension_names", None) or item.attrs.get("_ARRAY_DIMENSIONS")
            if not names or len(names) != item.ndim or None in names:
                names = [f"axis{i}" for i in range(item.ndim)]
            get = item.attrs.get
            out.put(item, names, "/" + name, unit=get("units"), scale=get("scale_factor") or 1, offset=get("add_offset"),
                    missing=get("_FillValue"))


def fits(path, out):
    from astropy.io import fits as reader

    with reader.open(path, do_not_scale_image_data=True, memmap=True) as file:
        for number, unit in enumerate(file):
            if unit.header.get("NAXIS", 0) < 1 or not isinstance(
                    unit, (reader.PrimaryHDU, reader.ImageHDU, reader.CompImageHDU)) or not unit.shape:
                continue
            head = unit.header
            out.put(unit.section if len(unit.shape) > 1 else unit.data, [f"naxis{len(unit.shape) - i}" for i in range(len(unit.shape))],
                    str(number), scale=head.get("BSCALE", 1), offset=head.get("BZERO"), unit=head.get("BUNIT"),
                    missing=head["BLANK"] if head["BITPIX"] > 0 and isinstance(head.get("BLANK"), int) else None)


def asdf_file(path, out):
    import asdf

    with asdf.open(path, lazy_load=False, memmap=False) as file:
        def walk(node, name):
            if isinstance(node, asdf.tags.core.NDArrayType) or isinstance(node, np.ndarray):
                data = np.asarray(node)
                if data.dtype.kind in "iufb":
                    out.put(data, [f"axis{i}" for i in range(data.ndim)], name)
            elif isinstance(node, dict):
                for key, child in node.items():
                    walk(child, f"{name}/{key}")
            elif isinstance(node, list):
                for key, child in enumerate(node):
                    walk(child, f"{name}/{key}")
        walk({key: value for key, value in file.tree.items() if key not in ("history", "asdf_library")}, "")


def xisf_file(path, out):
    import xisf

    file = xisf.XISF(path)
    for number in range(len(file.get_images_metadata())):
        out.put(file.read_image(number), ["y", "x", "sample"], str(number))


def dicom(path, out):
    import pydicom

    file = pydicom.dcmread(path)
    data = file.pixel_array
    color = file.get("SamplesPerPixel", 1) > 1
    if "TotalPixelMatrixColumns" in file and "PerFrameFunctionalGroupsSequence" not in file:
        # The frames are the tiles of one large picture, row by row.
        across = -(-file.TotalPixelMatrixColumns // file.Columns)
        down = -(-file.TotalPixelMatrixRows // file.Rows)
        tiles = data.reshape(-1, down, across, *data.shape[1:]).swapaxes(2, 3)
        data = tiles.reshape(len(tiles), down * file.Rows, across * file.Columns, *tiles.shape[5:])
        data = data[:, : file.TotalPixelMatrixRows, : file.TotalPixelMatrixColumns]
        outer = file.get("NumberOfOpticalPaths", 1), file.get("TotalPixelMatrixFocalPlanes", 1)
        if len(data) == outer[0] * outer[1] and 1 not in outer:
            data = data.reshape(*outer, *data.shape[1:])
    dims = ["frame", "focus"][: data.ndim - 2 - color] + ["y", "x"] + ["sample"] * color
    out.facts |= dict(width=file.Columns, height=file.Rows, pages=int(file.get("NumberOfFrames", 1) or 1),
                      photometric=file.get("PhotometricInterpretation"), bits=file.get("BitsStored"))
    out.put(data, dims, scale=float(file.RescaleSlope) if "RescaleSlope" in file else None,
            offset=float(file.RescaleIntercept) if "RescaleIntercept" in file else None)


def nibabel_file(path, out):
    import nibabel

    image = nibabel.load(path)
    data = image.dataobj
    stored = data.get_unscaled() if hasattr(data, "get_unscaled") else np.asarray(data)
    slope, inter = (getattr(data, "slope", None), getattr(data, "inter", None))
    names = ["i", "j", "k", "time"] if stored.ndim > 2 else ["i", "j"]
    names = [*names, "other4", "other5", "other6"][: stored.ndim]
    scaled = np.ndim(slope) == 0 and slope is not None
    out.put(stored.T, names[::-1], steps=[float(step) for step in image.header.get_zooms()][::-1],
            scale=float(slope) if scaled else None, offset=float(inter) if scaled else None)


def nrrd_file(path, out):
    import nrrd

    data, header = nrrd.read(path, index_order="C")
    out.put(data, [f"axis{i}" for i in reversed(range(data.ndim))])


def mrc(path, out):
    import mrcfile

    with mrcfile.mmap(path, permissive=True) as file:
        data = file.data
        out.put(data, "zyx"[3 - data.ndim:] if data.ndim < 4 else ["volume", *"zyx"])


def nd2_file(path, out):
    import nd2

    with nd2.ND2File(path) as file:
        names = dict(T="time", Z="z", C="channel", Y="y", X="x", S="sample", P="position")
        out.put(file.asarray(), [names[key] for key in file.sizes])


def czi(path, out):
    import aicspylibczi

    file = aicspylibczi.CziFile(path)
    if file.is_mosaic():
        raise Refused("aicspylibczi joins the tiles of a mosaic in its own way")
    names = dict(T="time", Z="z", C="channel", Y="y", X="x", A="sample", S="scene", B="block", H="phase", V="view", I="illumination", R="rotation", M="mosaic")
    data, sizes = file.read_image()
    keep = [i for i, (key, size) in enumerate(sizes) if size > 1 or key in "YXA"]
    data = data.reshape([sizes[i][1] for i in keep])
    out.put(data, [names[sizes[i][0]] for i in keep])


def openslide_file(path, out):
    import openslide

    with openslide.OpenSlide(path) as slide:
        class Level:
            shape = (slide.dimensions[1], slide.dimensions[0], 4)

            def __getitem__(self, pick):
                rows, columns = pick
                size = (columns.stop - columns.start, rows.stop - rows.start)
                return np.asarray(slide.read_region((columns.start, rows.start), 0, size))

        out.put(Level(), ["y", "x", "sample"], levels=slide.level_count, compression="JPEG", background=slide.properties.get("openslide.background-color"))


def gdal(path, out):
    """GDAL inside of rasterio."""
    import rasterio
    from rasterio.windows import Window

    with rasterio.open(path) as first:
        names = first.subdatasets or [path]
        # Text has no type. Read its numbers with all digits.
        options = dict(DATATYPE="Float64") if first.driver == "AAIGrid" else {}
    for name in names[:IMAGES]:
        with rasterio.open(name, **options) as file:
            class Bands:
                shape = (file.count, file.height, file.width)

                def __getitem__(self, pick):
                    band, rows, columns = pick
                    return file.read(int(band) + 1, window=Window(columns.start, rows.start, columns.stop - columns.start, rows.stop - rows.start))

            same = lambda values: values[0] if len(set(map(str, values))) == 1 else list(values)
            colors = [color.name for color in file.colorinterp]
            if not file.count:
                continue
            data = file.read() if file.dtypes[0].startswith("complex") else Bands()
            if len(set(file.dtypes)) > 1:
                # Bands of one type belong together, such as the colors and the heights of a grid.
                for kind in dict.fromkeys(file.dtypes):
                    out.put(file.read([i + 1 for i, other in enumerate(file.dtypes) if other == kind]), ["band", "y", "x"], kind)
                continue
            out.put(data, ["band", "y", "x"], None if name == path else name, driver=file.driver, missing=same(file.nodatavals),
                    scale=same(file.scales), offset=same(file.offsets), unit=same(file.units), colors=colors,
                    transform=[float(value) for value in file.transform[:6]] if file.driver != "GRIB" else None)


def grib(path, out):
    import eccodes

    with open(path, "rb") as file:
        number = 0
        while (handle := eccodes.codes_grib_new_from_file(file)) is not None:
            try:
                # The default of 9999 can also be a real value.
                eccodes.codes_set(handle, "missingValue", 1e34)
                values = eccodes.codes_get_values(handle)
                nx, ny = (eccodes.codes_get_long(handle, key) for key in ("Nx", "Ny"))
                column = eccodes.codes_get_long(handle, "jPointsAreConsecutive")
                data = values.reshape((nx, ny) if column else (ny, nx))
                if eccodes.codes_get_long(handle, "alternativeRowScanning"):
                    # The values are in the order of the file, where every second row runs backwards.
                    data[1::2] = data[1::2, ::-1]
                data[data == 1e34] = np.nan
                out.put(data, ["i", "j"] if column else ["j", "i"], str(number), unit=eccodes.codes_get(handle, "units"))
            finally:
                eccodes.codes_release(handle)
            number += 1


def rosetta(module):
    def read(path, out):
        import importlib

        for number, signal in enumerate(importlib.import_module("rsciio." + module).file_reader(path)):
            axes = signal["axes"]
            data = signal["data"]
            if data.dtype.names:
                names = list(data.dtype.names)
                # The fourth byte of an RGB picture in a DM file is not used.
                if names == ["R", "G", "B", "A"] and len(np.unique(data["A"])) == 1:
                    names.pop()
                data = np.stack([data[name] for name in names], -1)
            names = [f"named:{axis.get('name') or i}" for i, axis in enumerate(axes)] + ["sample"] * (data.ndim - len(axes))
            if module == "renishaw" and data.ndim == 3 and len(axes) == 3:
                # A map has its spectra last. Our planes are pictures at one shift, and the largest shift is stored first.
                data, names, axes = np.moveaxis(data[..., ::-1], -1, 0), [names[2], *names[:2]], [axes[2], *axes[:2]]
            meta = signal["metadata"].get("Signal", {}), signal["metadata"].get("General", {})
            # It writes a quantity as a name with the unit in brackets.
            quantity = re.search(r"\(([^()]*)\)$", str(meta[0].get("quantity") or ""))
            out.put(data, names, meta[1].get("title") or str(number), unit=quantity[1] if quantity else meta[0].get("quantity"),
                    units=[str(axis.get("units") or "") for axis in axes], origins=[float(axis.get("offset", 0)) for axis in axes],
                    steps=[float(axis.get("scale", 1)) for axis in axes])

    read.__name__ = "rosettasciio " + module
    return read


def fabio_file(path, out):
    import fabio

    with fabio.open(path) as image:
        frames = image.nframes
        out.facts["pages"] = frames
        for at in some(frames, 3):
            out.put(np.asarray((image.get_frame(at) if frames > 1 else image).data), "yx", frame=at)


def surface(path, out):
    from SurfaceTopography import open_topography

    file = open_topography(path)
    for number, channel in enumerate(file.channels):
        if channel.dim == 1:
            continue
        # The heights without a scale factor are what the file stores. Its first axis is x.
        found = channel.topography()
        heights = np.ma.filled(np.ma.asarray(found.heights(), dtype=float), np.nan)
        # Two units are those of the axes and of the values.
        unit = found.unit[1] if isinstance(found.unit, tuple) else found.unit
        out.put(heights.T, "yx", channel.name or str(number), unit=str(unit) if unit else None, sizes=[float(size) for size in found.physical_sizes], physical=True)


def igor(path, out):
    from igor2 import binarywave

    wave = binarywave.load(path)["wave"]
    data = np.asarray(wave["wData"])
    out.put(data.T, ["other3", "layer", "y", "x"][-data.ndim:])


def matlab(path, out):
    import scipy.io

    for name, data in scipy.io.loadmat(path).items():
        if isinstance(data, np.ndarray) and data.dtype.kind in "iufb" and data.size > 1:
            out.put(data.T, [f"column{i}" for i in reversed(range(data.ndim))], name)


def numpy_file(path, out):
    data = np.load(path, allow_pickle=False, mmap_mode="r" if path.endswith(".npy") else None)
    for name in data.files if hasattr(data, "files") else [None]:
        item = data[name] if name else data
        if item.dtype.kind in "iufb" and item.ndim:
            out.put(item, [f"axis{i}" for i in range(item.ndim)], name)


# ---- which reader for which file ----------------------------------------------------------------------------

FORMATS = {
    "png": dict(readers=[pillow, codec("apng"), ffmpeg], magick="png"),
    "png16": dict(readers=[codec("png"), ffmpeg, magick], magick="png"),
    "jpeg": dict(readers=[pillow, ffmpeg], magick="jpeg", lossy=True),
    "gif": dict(readers=[pillow, ffmpeg, magick], magick="gif"),
    "webp": dict(readers=[pillow, ffmpeg], magick="webp"),
    "avif": dict(readers=[codec("avif"), pillow, ffmpeg], lossy=True),
    "heif": dict(readers=[magick, ffmpeg], magick="heic", lossy=True),
    # libjxl gives linear light for a lossy picture with a profile, unless it is asked for sRGB.
    "jpegxl": dict(readers=[codec("jpegxl"), codec("jpegxl", transfer="SRGB", primaries="SRGB", whitepoint="D65")], lossy=True),
    "jp2": dict(readers=[codec("jpeg2k"), ffmpeg]),
    "bmp": dict(readers=[pillow, magick, ffmpeg], magick="bmp"),
    "ico": dict(readers=[pillow, magick], magick="ico"),
    "tga": dict(readers=[pillow, magick, ffmpeg], magick="tga"),
    "qoi": dict(readers=[codec("qoi"), ffmpeg]),
    "psd": dict(readers=[pillow, magick], magick="psd"),
    "netpbm": dict(readers=[netpbm, ffmpeg]),
    "hdr": dict(readers=[codec("rgbe"), ffmpeg]),
    "exr": dict(readers=[codec("exr"), ffmpeg]),
    "tiff": dict(readers=[tiff, gdal_picture, libtiff]),
    "geotiff": dict(readers=[gdal, tiff]),
    "ome-tiff": dict(readers=[tiff]),
    "slide": dict(readers=[tiff, openslide_file]),
    "mirax": dict(readers=[openslide_file]),
    "fits": dict(readers=[fits]),
    "asdf": dict(readers=[asdf_file]),
    "xisf": dict(readers=[xisf_file]),
    "hdf5": dict(readers=[hdf5]),
    "netcdf": dict(readers=[netcdf, hdf5]),
    "zarr": dict(readers=[zarr_store]),
    "dicom": dict(readers=[dicom]),
    "nibabel": dict(readers=[nibabel_file]),
    "nrrd": dict(readers=[nrrd_file]),
    "mrc": dict(readers=[mrc, rosetta("mrc")]),
    "nd2": dict(readers=[nd2_file]),
    "czi": dict(readers=[czi]),
    "grib": dict(readers=[grib, gdal]),
    "gdal": dict(readers=[gdal]),
    "igor": dict(readers=[igor, surface]),
    "mat5": dict(readers=[matlab]),
    "numpy": dict(readers=[numpy_file]),
    "surface": dict(readers=[surface]),
    "fabio": dict(readers=[fabio_file]),
    "marccd": dict(readers=[fabio_file, tiff]),
    "digital-surf": dict(readers=[rosetta("digitalsurf"), surface]),
}
for name, module in dict(dm="digitalmicrograph", emd="emd", ser="tia", blo="blockfile", mib="quantumdetector", bruker="bruker",
                         hspy="hspy", zspy="zspy", wdf="renishaw", jobin="jobinyvon", trivista="trivista", tvips="tvips",
                         streak="hamamatsu", prz="pantarhei", semper="semper", msa="msa", ripple="ripple", elid="phenom",
                         edax="edax", empad="empad", mla="mla_xpoints", delmic="delmic", arina="arina", tofwerk="tofwerk").items():
    FORMATS[name] = dict(readers=[rosetta(module)])
# The ZSpy reader of rosettasciio needs an older zarr.
FORMATS["zspy"]["readers"].insert(0, zarr_store)
for name in ("emd", "hspy", "delmic", "arina", "tofwerk"):
    FORMATS[name]["readers"].append(hdf5)

ENDINGS = {
    "dm3": "dm", "dm4": "dm", "emd": "emd", "ser": "ser", "emi": "ser", "blo": "blo", "mib": "mib", "bcf": "bruker", "spx": "bruker",
    "hspy": "hspy", "zspy": "zspy", "wdf": "wdf", "tvf": "trivista", "tvips": "tvips", "prz": "prz", "unf": "semper", "msa": "msa",
    "emsa": "msa", "rpl": "ripple", "elid": "elid", "spd": "edax", "spc": "edax", "xpoints": "mla", "sur": "digital-surf", "pro": "digital-surf",
    "edf": "fabio", "cbf": "fabio", "mar2300": "fabio", "mar3450": "fabio", "sfrm": "fabio", "kcd": "fabio", "ge": "fabio", "f2d": "fabio",
    "msk": "fabio", "mpa": "fabio", "smv": "fabio", "ibw": "igor", "mat": "mat5", "npy": "numpy", "npz": "numpy", "nd2": "nd2", "czi": "czi",
    "nii": "nibabel", "mgh": "nibabel", "mgz": "nibabel", "par": "nibabel", "head": "nibabel", "mnc": "nibabel", "nrrd": "nrrd", "nhdr": "nrrd",
    "mrc": "mrc", "map": "mrc", "ccp4": "mrc", "dcm": "dicom", "asdf": "asdf", "xisf": "xisf", "mrxs": "mirax", "tga": "tga", "ico": "ico",
    "cur": "ico", "grib": "grib", "grib2": "grib", "grb": "grib", "grb2": "grib", "grib1": "grib",
} | dict.fromkeys("al3d bcrf datx di frt gwy jpk lext mdt mi nid opd opdx plu plux sdf vk3 vk4 vk6 x3p spm oir".split(), "surface") | dict.fromkeys(
    "bag kap byn dt0 dt1 dt2 bil flt ers asc grd gsc gtx gxf img isg mem lan gis lcp ter ntf nitf gsb grc pix rsw mtw hgt"
    " dem raw cub lbl vic vicar iris jp2 dat hdr hdf".split(), "gdal")


def sniff(path):
    if os.path.isdir(path):
        return "zspy" if path.endswith(".zspy") else "zarr"
    start = head(path)
    ending = os.path.splitext(path)[1][1:].lower()
    name = os.path.basename(path).lower()
    if start[:8] == b"\x89PNG\r\n\x1a\n":
        return "png16" if len(start) > 24 and start[24] == 16 else "png"
    if ending == "mrxs":
        return "mirax"
    if start[:3] == b"\xff\xd8\xff":
        return "jpeg"
    if start[:4] in (b"II*\0", b"MM\0*", b"II+\0", b"MM\0+"):
        if ending in ("svs", "ndpi", "scn", "bif"):
            return "slide"
        if ending == "jpk":
            return "surface"
        if ending in ("mccd", "marccd") or start[1024:1028] in (b"MMX\0", b"XMM\0"):
            return "marccd"
        import openslide

        if openslide.OpenSlide.detect_format(path) not in (None, "generic-tiff"):
            return "slide"
        return "ome-tiff" if ".ome." in name else "tiff"
    for magic, kind in ((b"GIF8", "gif"), (b"BM", "bmp"), (b"qoif", "qoi"), (b"8BPS", "psd"), (b"#?R", "hdr"), (b"v/1\x01", "exr"),
                        (b"SIMPLE", "fits"), (b"#ASDF", "asdf"), (b"XISF0100", "xisf"), (b"CDF", "netcdf"), (b"\x93NUMPY", "numpy"),
                        (b"NRRD", "nrrd"), (b"GRIB", "grib"), (b"\xff\x0a", "jpegxl"), (b"\0\0\0\x0cJXL ", "jpegxl"),
                        (b"\0\0\0\x0cjP  ", "jp2"), (b"\xff\x4f\xff\x51", "jp2"), (b"\0\0\1\0", "ico"), (b"ZISRAWFILE", "czi")):
        if start.startswith(magic):
            return kind
    if start[:4] == b"RIFF" and start[8:12] == b"WEBP":
        return "webp"
    if start[4:8] == b"ftyp":
        brands = start[8:struct.unpack(">I", start[:4])[0]]
        return "avif" if b"avif" in brands or b"avis" in brands else "heif"
    if re.match(rb"P[1-7Ff]\s", start):
        return "netpbm"
    if start[128:132] == b"DICM":
        return "dicom"
    if start[:8] == b"\x89HDF\r\n\x1a\n":
        if ending in ("nc", "nc4"):
            return "netcdf"
        if ending == "mat":
            return "hdf5"
        if ending in ("emd", "hspy", "bag", "x3p", "datx", "mnc"):
            return ENDINGS[ending]
        import h5py

        with h5py.File(path, "r") as file:
            if "Acquisition0" in file:
                return "delmic"
            if "FullSpectra" in file:
                return "tofwerk"
        return "hdf5"
    if ending == "xml":
        return "jobin" if b"LSX" in start else "empad" if b"EMPAD" in start or b"raw_file" in start else None
    if ending == "img" and start[:2] == b"IM" and struct.unpack("<H", start[2:4])[0] < 4000:
        return "streak"
    if ending == "img" and start[:1] == b"{":
        return "fabio"
    if ending in ("nii",) or name.endswith(".nii.gz"):
        return "nibabel"
    return ENDINGS.get(ending)


def maker(path, kind):
    """The camera, instrument or program that a file names, and whether it has colors of its own."""
    words = []
    colors = False
    orientation = None
    if kind in ("jpeg", "png", "png16", "tiff", "ome-tiff", "geotiff", "slide", "webp", "heif", "avif", "gif", "marccd"):
        from PIL import Image

        with Image.open(path) as image:
            colors = "icc_profile" in image.info or b"cICP" in head(path) or (kind == "png16" and "gamma" in image.info)
            exif = image.getexif()
            orientation = exif.get(274)
            words = [exif.get(271), exif.get(272)] if exif.get(271) or exif.get(272) else [exif.get(305) or image.info.get("Software") or image.info.get("comment")]
    elif kind == "dicom":
        import pydicom

        file = pydicom.dcmread(path, stop_before_pixels=True)
        words = [file.get("Manufacturer"), file.get("ManufacturerModelName")]
    elif kind == "fits":
        from astropy.io import fits as reader

        cards = reader.getheader(path)
        words = [cards.get("TELESCOP") or cards.get("ORIGIN"), cards.get("INSTRUME")]
    elif kind == "netcdf":
        import netCDF4

        with netCDF4.Dataset(path) as file:
            words = [getattr(file, "institution", None) or getattr(file, "source", None)]
    words = [word.decode("latin1") if isinstance(word, bytes) else str(word) for word in words if word]
    # Versions and dates of one program are not another program.
    text = re.sub(r"\s+", " ", re.sub(r"[^ -~]", " ", " ".join(words))).strip()
    return re.sub(r"[ /]v?\d+(\.\d+)+.*$", "", text)[:60] or None, colors, orientation


def answer(request):
    path = request["path"]
    kind = sniff(path)
    readers = FORMATS.get(kind, {}).get("readers", [])
    turn = request.get("turn", 0)
    if turn >= len(readers):
        return dict(format=kind, none=True)
    reader = readers[turn]
    out = Answer(request["dump"])
    colors = False
    base = dict(format=kind, reader=reader.__name__, left=len(readers) - turn - 1, lossy=FORMATS[kind].get("lossy", False))
    try:
        base["source"], colors, out.orientation = maker(path, kind)
    except Exception:
        pass
    if kind in ("avif", "heif") and nclx(path)[1] in (16, 18):
        out.facts["hdr"] = True
    try:
        reader(path, out)
        if kind in ("tiff", "slide") and any("JPEG" in str(image.get("compression")) for image in out.images):
            base |= dict(lossy=True, limit="jpeg")
        if not out.images:
            return base | dict(refused="no array of numbers")
        return base | dict(images=out.images, more=out.more, colors=colors, facts={key: value for key, value in out.facts.items() if value is not None})
    except MemoryError:
        return base | dict(refused="out of memory")
    except Exception as error:
        return base | dict(refused=f"{type(error).__name__}: {error}"[:300])
    finally:
        out.dump.close()


def plain(value):
    if isinstance(value, np.generic):
        return value.item()
    if isinstance(value, np.ndarray):
        return value.tolist()
    if isinstance(value, bytes):
        return value.decode("latin1")
    return str(value)


def spread(paths):
    """How far two other decoders are apart, for the limits in reasons.json. In steps of 8-bit colors."""
    import tempfile

    for path in paths:
        found = []
        for turn in range(4):
            with tempfile.NamedTemporaryFile() as dump:
                reply = answer(dict(path=path, dump=dump.name, turn=turn))
                if reply.get("none"):
                    break
                if "images" in reply and not reply["facts"].get("hdr"):
                    image = reply["images"][0]
                    kind = np.dtype(image["type"])
                    data = np.fromfile(dump.name, kind, int(np.prod(image["shape"]))).reshape(image["shape"])
                    if data.ndim == 2:
                        data = data[..., None]
                    data = np.repeat(data, 3, 2) if data.shape[2] < 3 else data[..., :3]
                    found.append((reply["reader"], data / (257 if kind == np.uint16 else 1)))
        for name, data in found[1:]:
            if data.shape == found[0][1].shape:
                gap = np.abs(data - found[0][1])
                print(f"{gap.max():.2f}\t{gap.mean():.4f}\t{reply['format']}\t{found[0][0]} and {name}\t{path}", flush=True)


def versions():
    found = {name: version(name) for name in PACKAGES}
    found["python"] = sys.version.split()[0]
    for name, flag in (("ffmpeg", "-version"), ("magick", "-version")):
        found[name] = tool(name, flag).decode().split("\n")[0][:60] if shutil.which(name) else "not installed"
    return found


if __name__ == "__main__":
    if "--versions" in sys.argv:
        print(json.dumps(versions()))
        sys.exit()
    warnings.filterwarnings("ignore")
    if "--spread" in sys.argv:
        spread(sys.argv[sys.argv.index("--spread") + 1 :])
        sys.exit()
    # Some readers print. Keep the answers apart from that.
    answers = os.fdopen(os.dup(1), "w")
    os.dup2(2, 1)
    for line in sys.stdin:
        reply = answer(json.loads(line))
        # NaN and infinity are not JSON.
        text = json.dumps(reply, default=plain)
        text = re.sub(r"(?<=[\[:, ])(NaN|-?Infinity)(?=[,\]}])", r'"\1"', text)
        answers.write(text + "\n")
        answers.flush()
