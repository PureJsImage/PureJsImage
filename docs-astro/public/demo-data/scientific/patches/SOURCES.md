# Image 76 • Fluorescence and manual labels

Johanna Jukkala and Guillaume Jacquemet (2023).
[ZeroCostDL4Mic - Stardist 2D example training and test dataset (light)](https://doi.org/10.5281/zenodo.7949940).
Zenodo, version 1. [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
Please keep this credit with copies and describe any changes you make.

The [record](https://zenodo.org/records/7949940) and
[license metadata](https://zenodo.org/api/records/7949940) cover the paired images.
Checked 2026-12-20. The archive has no separate license notices.
The authors imaged DCIS.COM LifeAct-RFP cells with SiR-DNA on a spinning disk confocal
microscope. They [outlined nuclei by hand](https://github.com/HenriquesLab/ZeroCostDL4Mic/wiki/Stardist).
The demo runs an identity reconstruction. No model runs.

## Download and changes

[Stardist.zip](https://zenodo.org/records/7949940/files/Stardist.zip?download=1)
contains 53,531,881 bytes. Zenodo MD5 `bfa1e08d4c0f4285a68efa258a7a3808`.
SHA-256 `d01ac95c92c987f2e027947c219c7790160c59eee2650c4710ee4784ba277101`.

The demo ZIP renames and recompresses two complete TIFF files and adds this note.
Both TIFFs have the original bytes and the same original name,
`cell migration R1 - Position 58_XY1562686154_Z0_T00_C1-image76.tif`.

| Directory in Stardist.zip | Demo name | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| `Stardist/Test - Images/` | `signal.tif` | 2,097,528 | `ff48004dcf6236a6bdc16e92d978064cdfd2dcdab8412feab638614343f77fd3` |
| `Stardist/Test - Masks/` | `labels.tif` | 1,050,272 | `d679cf9ed4db76481cb16eabd24588095f19c7ef979fc9ec3327dbcc95e55884` |

To rebuild the ZIP from a cached original in the PureJsImage checkout, use the
Node version in `.nvmrc` and run `node scripts/real-demos/patches.ts /path/to/Stardist.zip`.

## Checks

Tifffile 2026.12.12 and NumPy 2.5.5 read the two 1024 × 1024 planes independently.
The fluorescence is big-endian uint16, range 0 to 8,023. The ImageJ unit is µm.
Both resolution tags give 1,577,923 / 1,000,000 pixels per µm, or 633.7445 nm
per pixel. This rounds to the record's 634 nm. The mask has no physical scale.
The demo uses pixel coordinates on both grids and the uint8 palette indices for IDs.

There are 209 distinct nonzero IDs and 96,218 labeled pixels. At zero-based
(208, 208), the signal is 470 and the manual ID is 14. The four patch cores own
101, 89, 123 and 212 pixels of that ID in row order. Both outside edges and
interior pixels count in the full comparison.
