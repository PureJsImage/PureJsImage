"""Write DICOM images with color tables and windows, and what pydicom shows for them. Also lossless
JPEG 2000 files that miss coding passes. The patient is made up. Needs pydicom, numpy and Pillow.

The colors come from apply_color_lut, and the grays from apply_modality_lut, apply_windowing and
apply_voi, scaled to 0 to 255. pydicom does not turn MONOCHROME1 around, so this script does.
"""

import base64
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image
from pydicom import dcmread
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.encaps import encapsulate
from pydicom.pixels import apply_color_lut, apply_modality_lut, apply_voi, apply_windowing, pixel_array
from pydicom.sequence import Sequence
from pydicom.uid import UID

here = Path(__file__).parent / "display"
here.mkdir(exist_ok=True)
expected = {}
r, c = np.indices((10, 18))


def save(name, pixels, interpretation, bits, stored, extra, jpeg2000=None):
    file = Dataset()
    file.file_meta = FileMetaDataset()
    file.file_meta.TransferSyntaxUID = UID("1.2.840.10008.1.2" + (".4.90" if jpeg2000 else ".1"))
    sop = "1.2.840.10008.5.1.4.1.1.7"
    file.file_meta.MediaStorageSOPClassUID = file.SOPClassUID = sop
    file.file_meta.MediaStorageSOPInstanceUID = file.SOPInstanceUID = "1.2.3.4"
    file.PatientName, file.PatientID, file.Modality = "Doe^Jane", "SECRET-77", "OT"
    file.Rows, file.Columns = pixels.shape[-2:]
    file.SamplesPerPixel = 1
    file.PhotometricInterpretation = interpretation
    file.BitsAllocated, file.BitsStored, file.HighBit = bits, stored, stored - 1
    signed = pixels.min() < 0
    file.PixelRepresentation = int(signed)
    if pixels.ndim == 3:
        file.NumberOfFrames = len(pixels)
    for key, value in extra.items():
        setattr(file, key, value)
    file.PixelData = pixels.astype(f"<{'i' if signed else 'u'}{bits // 8}").tobytes()
    file["PixelData"].VR = "OW" if bits > 8 and not jpeg2000 else "OB"
    if jpeg2000:
        file.PixelData = encapsulate(jpeg2000)
        file["PixelData"].is_undefined_length = True
    file.save_as(here / f"{name}.dcm", enforce_file_format=True)
    return dcmread(here / f"{name}.dcm")


def keep(name, shown):
    expected[name] = base64.b64encode(shown.astype(np.uint8).tobytes()).decode()


def palette(name, pixels, bits, count, first, depth, data, segmented=False):
    extra = {}
    for color, table in zip(("Red", "Green", "Blue"), data):
        extra[f"{color}PaletteColorLookupTableDescriptor"] = [count, first, depth]
        kind = "Segmented" if segmented else ""
        extra[f"{kind}{color}PaletteColorLookupTableData"] = np.asarray(
            table, "<u1" if depth == 8 else "<u2"
        ).tobytes()
    file = save(name, pixels, "PALETTE COLOR", bits, bits, extra)
    if name != "palette-damaged":
        shown = apply_color_lut(file.pixel_array, file)
        keep(name, shown >> 8 if shown.dtype == np.uint16 else shown)


steps = np.arange(200)
bright = [(steps * 5) % 256, 255 - steps, (steps * steps // 7) % 256]
palette("palette", 14 * r + 5 * c, 8, 200, 10, 8, bright)
palette("palette-damaged", 14 * r + 5 * c, 8, 200, 10, 8, [bright[0], bright[1][:90], bright[2]])
steps = np.arange(300)
deep = np.stack([970 + 20 * r + 9 * c, 1330 - 20 * r - 9 * c])
wide = [steps * 217, 65535 - steps * 200, (steps * 9001) % 65536]
palette("palette-deep", deep, 16, 300, 1000, 16, wide)
# Entries, lines, and a repeat of the first two segments. No step ends in a half, which numpy rounds to even.
red = [0, 4, 9, 80, 30, 7, 1, 101, 157, 2, 2, 0, 0, 0, 0, 1, 46, 251]
green = [0, 1, 255, 1, 255, 0]
blue = [0, 6, 1, 2, 3, 4, 5, 6, 1, 250, 130, 0]
palette("palette-segments", 14 * r + 5 * c, 8, 256, 0, 8, [red, green, blue], True)
red = [0, 2, 0, 900, 1, 254, 65535]
green = [0, 1, 65535, 1, 255, 255]
blue = [0, 3, 1000, 60000, 5, 1, 253, 32768]
palette("palette-segments-deep", 14 * r + 5 * c, 16, 256, 0, 16, [red, green, blue], True)


def gray(name, pixels, interpretation, stored, extra, show):
    """`show` gives the display values and their lowest and highest number."""
    file = save(name, pixels, interpretation, 16, stored, extra)
    shown, low, high = show(file)
    shades = np.floor((shown - low) / (high - low) * 255 + 0.5)
    keep(name, 255 - shades if interpretation == "MONOCHROME1" else shades)


ct = 40 * r + 30 * c - 300
hu = dict(RescaleSlope=1, RescaleIntercept=-100, RescaleType="HU")


def windowed(file):
    # The function writes this range, so a picture can be scaled back.
    values = apply_modality_lut(file.pixel_array, file)
    ends = apply_windowing(np.array([-1e9, 1e9]), file)
    return apply_windowing(values, file), *ends


two = dict(WindowCenter=[40, -200], WindowWidth=[400, 900])
gray("window", ct, "MONOCHROME2", 12, {**hu, **two}, windowed)
gray("window-white", ct, "MONOCHROME1", 12, {**hu, **two}, windowed)
exact = dict(WindowCenter=12.5, WindowWidth=333.5, VOILUTFunction="LINEAR_EXACT")
gray("window-exact", ct, "MONOCHROME2", 12, {**hu, **exact}, windowed)
sigmoid = dict(WindowCenter=-60, WindowWidth=350, VOILUTFunction="SIGMOID")
gray("window-sigmoid", ct, "MONOCHROME2", 12, {**hu, **sigmoid}, windowed)
gray("window-sigmoid-white", ct, "MONOCHROME1", 12, {**hu, **sigmoid}, windowed)


def lookup(count, first, bits, data, signed=False):
    item = Dataset()
    item.add_new(0x00283002, "SS" if signed else "US", [count, first, bits])
    item.add_new(0x00283006, "OW", np.asarray(data, "<u2").tobytes())
    return Sequence([item])


ramp = np.floor(4095 * (np.arange(400) / 399) ** 2)
table = dict(VOILUTSequence=lookup(400, -250, 12, ramp, True))
gray("table", ct, "MONOCHROME2", 12, {**hu, **table},
     lambda file: (apply_voi(apply_modality_lut(file.pixel_array, file).astype(int), file), 0, 4095))
stored = 3 * r + 20 * c
values = 60000 - np.floor(60000 * np.sqrt(np.arange(300) / 299))
modality = dict(ModalityLUTSequence=lookup(300, 40, 16, values))
modality["ModalityLUTSequence"][0].ModalityLUTType = "US"
gray("values-table", stored, "MONOCHROME2", 12,
     {**modality, "WindowCenter": 30000, "WindowWidth": 40000}, windowed)

# Two frames have a window of their own, and the third one has that of the shared group.
frames, shades = np.stack([ct, ct, ct]), []
own = [(0, 100), (200, 1000), None]
groups = Sequence()
for window in own:
    item = Dataset()
    if window:
        voi = Dataset()
        voi.WindowCenter, voi.WindowWidth = window
        item.FrameVOILUTSequence = Sequence([voi])
    groups.append(item)
voi = Dataset()
voi.WindowCenter, voi.WindowWidth = -100, 500
shared = Dataset()
shared.FrameVOILUTSequence = Sequence([voi])
file = save("frames", frames, "MONOCHROME2", 16, 12, {
    "PerFrameFunctionalGroupsSequence": groups,
    "SharedFunctionalGroupsSequence": Sequence([shared]),
    "WindowCenter": 5, "WindowWidth": 5,
})
for window in own:
    file.WindowCenter, file.WindowWidth = window or (-100, 500)
    shades.append(np.floor((apply_windowing(ct, file) + 2048) / 4095 * 255 + 0.5))
keep("frames", np.stack(shades))


def noisy(seed):
    down, across = np.mgrid[0:32, 0:32]
    noise = np.random.default_rng(seed).normal(0, 3, (32, 32))
    return (1000 + 5 * np.sin(across / 19) * np.cos(down / 17) + noise).astype("<u2")


def lossless(pixels, share=1.0):
    """The part of a lossless codestream that fits into this share of its bytes."""
    def saved(**options):
        file = io.BytesIO()
        Image.fromarray(pixels).save(file, "JPEG2000", no_jp2=True, irreversible=False, **options)
        return file.getvalue()
    whole = saved()
    if share == 1:
        return whole
    return saved(quality_mode="rates", quality_layers=[pixels.nbytes / (len(whole) * share)])


def missing_passes(name, pixels, shares):
    data = [lossless(frame, share) for frame, share in zip(pixels, shares)]
    file = save(name, pixels if len(pixels) > 1 else pixels[0], "MONOCHROME2", 16, 16, {}, data)
    read = pixel_array(file).reshape(pixels.shape)
    expected[name] = base64.b64encode(read.astype("<u2").tobytes()).decode()
    return np.abs(read.astype(int) - pixels).max(axis=(1, 2)).tolist()


# OpenJPEG leaves out passes here that change no value, as GDCM does in its files.
assert missing_passes("passes-idle", np.stack([noisy(35)]), [0.999]) == [0]
# The first frame is whole. The others lost a few passes and many passes.
frames = np.stack([noisy(1), noisy(2), noisy(3)])
assert missing_passes("passes-cut", frames, [1, 0.95, 0.3]) == [0, 1, 11]
(here / "pydicom.json").write_text(json.dumps(expected, indent=1) + "\n")
