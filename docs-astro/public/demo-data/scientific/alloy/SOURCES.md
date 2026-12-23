# Figure 10 alloy detector crop

Credit for the [NRRD crop](fig10-crop.nrrd) and maps made from it

Jiří Kozlík (Charles University), [Figure 10 EDAX data](https://doi.org/10.5281/zenodo.13834660),
Zenodo v1, 2024, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
PureJsImage cropped the detector grid, copied the energy scale from the SPC and
stored the original counts as a gzip NRRD. Please keep this credit when sharing.

## Original files

The [dataset record](https://zenodo.org/records/13834660) and
[license metadata](https://zenodo.org/api/records/13834660) were checked on
2026-12-20. The record identifies the SPD and SPC files as EDAX Genesis data
for the as-sintered alloys. Both Figure 10 files refer to AlTiNbMoCr.
The deposit credits Jiří Kozlík and František Lukáč as data curators.

The dataset is titled “Experimental data related to the publication ‘Phase Composition
of AlTiNbMoV, AlTiNbTaZr and AlTiNbMoCr Refractory Complex Concentrated Alloys:
A Correlation of Predictions and Experiment’”. See [Kozlík et al. (2024)](https://doi.org/10.1007/s11661-024-07595-2).

| File | Bytes | Zenodo MD5 | SHA-256 |
| --- | ---: | --- | --- |
| [Fig10_EDS_AlTiNbMoCr_as-sintered.spd](https://zenodo.org/records/13834660/files/Fig10_EDS_AlTiNbMoCr_as-sintered.spd?download=1) | 56,321,068 | `ed960322cb1d27b39847ed78e0d5ebb9` | `1b106fa2a4e1ad0b3cb9df4c16e2303b586359c2368b05ce36233f07a1adc8b7` |
| [Fig10_EDS_AlTiNbMoCr_as-sintered.spc](https://zenodo.org/records/13834660/files/Fig10_EDS_AlTiNbMoCr_as-sintered.spc?download=1) | 20,994 | `8318bf5f0a1aab68fd58155928aa1705` | `12d8c0ff9d0cc0ec82232fa91a47ce1b954f8e3827065d617fd39b35407c6c65` |

The original headers refer to a local instrument path and an image filename.
The derivative excludes those headers, the whole-field spectrum and all other
instrument metadata. No microscope image, registration or IPR scale accompanies
this pair. Positions are detector pixel indices, with X increasing to the right
and Y increasing down the displayed map.

## Rebuild and check

Save both files under their original names in a cache outside the checkout.
From the PureJsImage root, use the Node version in `.nvmrc` (26.15.0).

```sh
node scripts/real-demos/alloy.ts /path/to/cache
```

The script verifies each size and SHA-256 before parsing. It checks that the
sum over all 51,200 detector pixels equals the stored SPC count at every bin.
It writes `docs-astro/public/demo-data/scientific/alloy/fig10-crop.nrrd`
(373,412 bytes, SHA-256 `a8032d9becfb934914398074252210050243c3b2f2aadd3b168909c16ee248df`).

The selection is X [184, 248), Y [64, 128), bins [0, 1100), all zero-based with
the stop excluded. The NRRD lists energy, X and Y from fastest to slowest.
The stored energy is bin index × 0.01 keV. The header records the starting
detector indices in `axis mins`. The viewer adds (184, 64) to crop coordinates.
No spatial averaging, resampling, background subtraction or peak assignment is
applied. Each displayed pixel uses a linear color scale from zero to the
largest count sum in the selected window.

An independent NumPy 2.5.5 check read SPD 1001 as uint8 after 1,068 bytes,
reshaped to [200, 256, 1100] in C order. All 1,100 spatial sums in uint64
matched the little-endian uint32 values at byte 3,840 of SPC 0.70 for this
pair. The field total is 6,944,974. Pynrrd 1.1.4 in C order matched every
sample of the direct NumPy slice. The uncompressed count array has
4,505,600 bytes, SHA-256 `4da2864d025c3524cec4acceaa45f6d89208eb22f8b16692f11f0523ec70c7a7`.

| Bins | Crop sum |
| --- | ---: |
| [0, 1100) | 566,976 |
| [140, 160) | 51,974 |
| [207, 228) | 162,327 |
| [435, 465) | 27,051 |
| [530, 550) | 23,325 |

Over all bins, detector (193, 71) has 158 counts and (191, 73) has 174.
[Repeat the crop sum in Node.js](https://purejsimage.com/scientific/edax/#repeat-the-alloy-measurement).
