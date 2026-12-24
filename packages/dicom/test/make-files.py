"""Writes the small DICOM files for dicom.ts next to this file. The patient is made up.

Run with pydicom and numpy installed. It prints the values and pictures of pydicom, for dicom.ts.
"""
import hashlib
import pathlib

import numpy as np
from pydicom import dcmread
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.pixels import apply_rescale, apply_windowing
from pydicom.sequence import Sequence
from pydicom.uid import ExplicitVRLittleEndian

folder = pathlib.Path(__file__).parent


def write(name, pixels, photometric='MONOCHROME2', modality='CT', sop='1.2.840.10008.5.1.4.1.1.2', **tags):
    file = Dataset()
    file.file_meta = FileMetaDataset()
    file.file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
    file.file_meta.MediaStorageSOPClassUID = file.SOPClassUID = sop
    file.file_meta.MediaStorageSOPInstanceUID = file.SOPInstanceUID = '1.2.3.4'
    file.StudyInstanceUID, file.SeriesInstanceUID = '1.2.3', '1.2.3.1'
    file.PatientName, file.PatientID, file.PatientBirthDate = 'Doe^Jane', 'SECRET-77', '19700102'
    file.Modality, file.PhotometricInterpretation = modality, photometric
    color = photometric == 'RGB'
    if pixels.ndim == 3 and not color:
        file.NumberOfFrames = len(pixels)
    file.Rows, file.Columns = pixels.shape[:2] if color else pixels.shape[-2:]
    file.SamplesPerPixel = 3 if color else 1
    if color:
        file.PlanarConfiguration = 0
    file.BitsAllocated = file.BitsStored = 8 * pixels.dtype.itemsize
    file.HighBit = file.BitsStored - 1
    file.PixelRepresentation = int(pixels.dtype.kind == 'i')
    for tag, value in tags.items():
        setattr(file, tag, value)
    file.PixelData = pixels.tobytes()
    file.save_as(folder / name, enforce_file_format=True)


def steps(start):
    return (start + 40 * np.add.outer(6 * np.arange(8), np.arange(10))).astype('int16')


bone = {'WindowCenter': [40, 600], 'WindowWidth': [400, 2800], 'WindowCenterWidthExplanation': ['SOFT', 'BONE']}
stack = np.stack([steps(0), steps(300), steps(600)])
write('frames.dcm', stack, RescaleSlope=1, RescaleIntercept=-1024, RescaleType='HU', PixelSpacing=[0.5, 0.4], **bone)
write('white-is-zero.dcm', steps(0).astype('uint16'), 'MONOCHROME1', 'DX', WindowCenter=1000, WindowWidth=1501)
write('sigmoid.dcm', steps(0), modality='MR', WindowCenter=900, WindowWidth=800, VOILUTFunction='SIGMOID')
table = Dataset()
table.add_new(0x00283002, 'US', [2, 0, 16])
table.ModalityLUTType = 'OD'
table.add_new(0x00283006, 'US', [7, 9])
write('table.dcm', steps(0), 'MONOCHROME2', 'CR', ModalityLUTSequence=Sequence([table]), WindowCenter=8, WindowWidth=2)


def own_window(center):
    window, frame = Dataset(), Dataset()
    window.WindowCenter, window.WindowWidth = center, 100
    frame.FrameVOILUTSequence = Sequence([window])
    return frame


own = Sequence([own_window(100), own_window(200)])
enhanced_mr = '1.2.840.10008.5.1.4.1.1.4.1'
write('own-windows.dcm', stack[:2], 'MONOCHROME2', 'MR', enhanced_mr, PerFrameFunctionalGroupsSequence=own)
colors = {f'{name}PaletteColorLookupTableDescriptor': [4, 0, 16] for name in ('Red', 'Green', 'Blue')}
# Red, green, blue and a dark orange.
shades = {'Red': [65535, 0, 0, 40000], 'Green': [0, 65535, 0, 20000], 'Blue': [0, 0, 65535, 0]}
colors |= {f'{name}PaletteColorLookupTableData': np.array(table, '<u2').tobytes() for name, table in shades.items()}
palette = (np.arange(80, dtype='uint8') % 4).reshape(8, 10)
write('palette.dcm', palette, 'PALETTE COLOR', 'US', '1.2.840.10008.5.1.4.1.1.6.1', **colors)
ramp = np.stack([25 * np.indices((8, 10))[1], 30 * np.indices((8, 10))[0], np.full((8, 10), 77)], axis=2)
write('color.dcm', ramp.astype('uint8'), 'RGB', 'US', '1.2.840.10008.5.1.4.1.1.6.1')

for name in ('frames.dcm', 'white-is-zero.dcm', 'sigmoid.dcm'):
    file = dcmread(folder / name)
    values = np.atleast_3d(apply_rescale(file.pixel_array, file))
    print(name, 'values', hashlib.sha256(values.astype('float32').tobytes()).hexdigest())
    for index in range(len(file.WindowCenter) if name == 'frames.dcm' else 1):
        shown = apply_windowing(values, file, index)
        low, high = {'frames.dcm': (-33792, 31743), 'sigmoid.dcm': (-32768, 32767)}.get(name, (0, 65535))
        gray = (shown - low) / (high - low) * 255
        print(name, 'window', index, shown.min(), shown.max(), np.round(gray.reshape(-1)[:30], 2).tolist())
