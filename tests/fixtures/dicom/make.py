"""Write DICOM images with color, and what pydicom reads from them. The patient is made up.

Needs pydicom, numpy, Pillow and imagecodecs. Colors come from pydicom.pixels.pixel_array, which
gives RGB. It cannot read HTJ2K, so that frame is lossless and compared with what went in.
"""

import base64
import io
import json
from pathlib import Path

import imagecodecs
import numpy as np
from PIL import Image
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.encaps import encapsulate
from pydicom.pixels import convert_color_space, pixel_array
from pydicom.pixels.encoders import RLELosslessEncoder
from pydicom.uid import UID

here = Path(__file__).parent / "color"
here.mkdir(exist_ok=True)
expected = {}
native, rle, jpeg = "1.2.840.10008.1.2.1", "1.2.840.10008.1.2.5", "1.2.840.10008.1.2.4.50"
lossless, lossy = "1.2.840.10008.1.2.4.90", "1.2.840.10008.1.2.4.91"
ht = "1.2.840.10008.1.2.4.201"

r, c = np.indices((10, 18))
image = np.stack([14 * c, 25 * r, 255 - 7 * (r + c)], axis=-1).astype(np.uint8)
image[2:6, 3:8] = (220, 30, 40)
image[4:9, 9:14] = (10, 90, 200)
second = image[:, ::-1]


def write(name, data, syntax, interpretation, bits=8, stored=None, frames=1, planar=0, vr=None):
    file = Dataset()
    file.file_meta = FileMetaDataset()
    file.file_meta.TransferSyntaxUID = UID(syntax)
    sop = "1.2.840.10008.5.1.4.1.1.3.1"
    file.file_meta.MediaStorageSOPClassUID = file.SOPClassUID = sop
    file.file_meta.MediaStorageSOPInstanceUID = file.SOPInstanceUID = "1.2.3.4"
    file.PatientName, file.PatientID, file.Modality = "Doe^Jane", "SECRET-77", "US"
    file.Rows, file.Columns, file.SamplesPerPixel = 10, 18, 3
    file.PhotometricInterpretation, file.PlanarConfiguration = interpretation, planar
    file.BitsAllocated, file.BitsStored = bits, stored or bits
    file.HighBit, file.PixelRepresentation = file.BitsStored - 1, 0
    if frames > 1:
        file.NumberOfFrames = frames
    file.PixelData = encapsulate(data) if isinstance(data, list) else data
    file["PixelData"].VR = vr or ("OW" if bits > 8 else "OB")
    file["PixelData"].is_undefined_length = isinstance(data, list)
    file.save_as(here / f"{name}.dcm", enforce_file_format=True)
    pixels = image if syntax == ht else pixel_array(here / f"{name}.dcm")
    expected[name] = base64.b64encode(pixels.astype(f"<u{bits // 8}").tobytes()).decode()


def planes(pixels):
    return np.moveaxis(pixels, -1, -3).tobytes()


def coded(kind, **options):
    file = io.BytesIO()
    Image.fromarray(image).save(file, kind, **options)
    return file.getvalue()


ybr = convert_color_space(np.stack([image, second]), "RGB", "YBR_FULL")
write("planes", planes(np.stack([image, second])), native, "RGB", frames=2, planar=1)
write("ybr", ybr.tobytes(), native, "YBR_FULL", frames=2)
write("ybr-planes", planes(ybr[0]), native, "YBR_FULL", planar=1)
deep = (image.astype("<u2") * 16 + 5) | 0xA000
write("deep-planes", planes(deep), native, "RGB", 16, 12, planar=1)
first = ybr[0]
pairs = np.empty((10, 9, 4), np.uint8)
pairs[..., 0], pairs[..., 1] = first[:, ::2, 0], first[:, 1::2, 0]
pairs[..., 2:] = first[:, ::2, 1:]
write("pairs", pairs.tobytes(), native, "YBR_FULL_422")


def run_lengths(pixels, bits, interpretation):
    options = dict(rows=10, columns=18, samples_per_pixel=3, bits_allocated=bits, bits_stored=bits,
                   pixel_representation=0, photometric_interpretation=interpretation,
                   number_of_frames=1, planar_configuration=0)
    return RLELosslessEncoder.encode(pixels.tobytes(), **options)


write("rle-ybr", [run_lengths(frame, 8, "YBR_FULL") for frame in ybr], rle, "YBR_FULL", frames=2, planar=1)
wide = image.astype("<u2") * 257 - np.arange(18, dtype="<u2")[None, :, None]
write("rle-deep", [run_lengths(wide, 16, "RGB")], rle, "RGB", 16, planar=1)

write("jpeg-422", [coded("JPEG", quality=95, subsampling="4:2:2")], jpeg, "YBR_FULL_422")


def without_markers(data):
    """Drop APP segments and name the components 1, 2 and 3, so that nothing says it is RGB."""
    out, at = bytearray(data[:2]), 2
    while data[at + 1] != 0xDA:
        end = at + 2 + int.from_bytes(data[at + 2 : at + 4], "big")
        if data[at + 1] < 0xE0:
            out += data[at:end]
            if data[at + 1] == 0xC0:
                for n in range(3):
                    out[len(out) - 9 + 3 * n] = n + 1
        at = end
    out += data[at:]
    scan = out.index(b"\xff\xda")
    for n in range(3):
        out[scan + 5 + 2 * n] = n + 1
    return bytes(out)


write("jpeg-rgb", [without_markers(coded("JPEG", quality=95, keep_rgb=True))], jpeg, "RGB")
# Its JFIF marker says YCbCr, and that is what it holds. The interpretation is wrong.
write("jpeg-jfif", [coded("JPEG", quality=95, subsampling="4:4:4")], jpeg, "RGB")
whole = dict(no_jp2=True, num_resolutions=3)
write("j2k-rct", [coded("JPEG2000", mct=1, irreversible=False, **whole)], lossless, "YBR_RCT", vr="OW")
write("j2k-ict", [coded("JPEG2000", mct=1, irreversible=True, quality_layers=[4], **whole)], lossy, "YBR_ICT")
write("j2k-rgb", [coded("JPEG2000", mct=0, irreversible=False, **whole)], lossless, "RGB")
frame = imagecodecs.htj2k_encode(image, rgb=True, reversible=True, resolutions=3)
assert np.array_equal(imagecodecs.htj2k_decode(frame), image)
write("ht-rct", [frame], ht, "YBR_RCT")
(here / "pydicom.json").write_text(json.dumps(expected, indent=1) + "\n")
