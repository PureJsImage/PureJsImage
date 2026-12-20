# Apollo 17 soil 79221

[Compare the stored counts](https://purejsimage.com/scientific/eds/?sample=lunar)
or [get the original BCF](https://zenodo.org/records/8403583/files/FigS3_merrillite_context.bcf?download=1).

## Credit and changes

Katherine D. Burgess, Brittany A. Cymes and Rhonda M. Stroud (2023).
*Hydrogen-bearing vesicles in space weathered lunar calcium-phosphates*.
[Zenodo v1](https://doi.org/10.5281/zenodo.8403583),
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
The [record](https://zenodo.org/records/8403583) lists the last author as Rhonda M. Stoud.
We use the spelling in the [paper](https://doi.org/10.1038/s43247-023-01060-5).
The [NASA sample report](https://www.nasa.gov/wp-content/uploads/static/history/alsj/a17/a17ppsta9.pdf#page=10)
identifies the mission. The image and spectrum come from the data deposit.

The [ASDF extract](apollo-79221.asdf) keeps three little-endian arrays from
the BCF for Supplementary Figure S3.

| ASDF array | BCF field | Contents |
| --- | --- | --- |
| HAADF | image/0 | 464 rows by 452 columns of uint16 microscope intensities, original order |
| SpectrumData0 | SpectrumData0 | 2,048 uint32 counts from the stored sum |
| energy_keV_origin_step | CalibAbs, CalibLin | Two float64 values, −0.472597255 keV and 0.010001 keV per channel |

The extract preserves all values in those arrays. The header carries the credit.
We omitted the sparse spatial spectra, auxiliary images, overlays, instrument
identifiers and other vendor metadata. The page stretches the image linearly
from 3,322 to 26,724 for display. The horizontal axis is a zero-based channel
index. The energy readout shows the centers of the first and last included
channels rounded to four decimal places. No element identification follows from
these counts. See the paper for the separate electron energy-loss measurements.

## File checks

We checked the [version metadata](https://zenodo.org/api/records/8403583),
file list, license and instrument contents on 2026-12-20. The record has no
separate README or file-specific restrictions. We checked the image and
embedded fields for identifying text, paths and operator details. The published
extract contains the science arrays and public credit only.

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| FigS3_merrillite_context.bcf | 4,755,736 | `4212213188f9b67bcd6458cc19d1cd2e59c7616fcc2cc6227a1ad39721980d22` |
| apollo-79221.asdf | 428,683 | `c6f42a8bfd352de0a32a885af799c1cfcb4c830dff15c37ec3e2576f476b3a7f` |

The original matches Zenodo MD5 `5a525949caecfeb391246fadd4aef92d`.
From a PureJsImage checkout on little-endian Node.js 26, run
`node scripts/real-demos/lunar.ts /path/to/FigS3_merrillite_context.bcf`.
The command checks the input before decoding and compares the reopened extract
to the original.

Independently, Python asdf 6.0.0 and RosettaSciIO 0.16.0 agreed on all 209,728
image values, all 2,048 channels and the calibration. At (81, 144) the image
is 19,912. At (144, 81) it is 16,730. Channels 410 through 429 give 13,040
counts out of 126,948. The [terminal recipe](https://purejsimage.com/scientific/eds/#check-the-lunar-spectrum)
reads these channels directly from the BCF with PureJsImage 0.28.0.

## Why there is no spatial selection

The stored sum does not give positions. Counting the X coordinates in each
packed detector row found 95,243 recorded positions and 114,485 missing ones.
Every row is incomplete. The events at recorded positions add up to the stored
spectrum in all 2,048 channels. This check cannot supply the missing spectra.

For comparison we checked two other files outside the demo. Both contain
64 × 64 regions with a record for every detector pixel. A direct unpack of
the 12-bit event channels matched RosettaSciIO at every pixel and bin inside
each region. Coordinates are zero-based. Upper bounds are excluded.

| External acquisition | Native limitation in 0.28.0 | Independent detector check |
| --- | --- | --- |
| [FigS4b-c_EDSmap_Bruker.bcf](https://zenodo.org/records/8403583), same deposit | 147,877 missing positions in 388 rows | X [400, 464), Y [208, 272). 39,774 events, including 6,853 in channels [410, 430). |
| [Fig-4-B-E-G.bcf](https://doi.org/10.5061/dryad.sr34t33), Clément Jauvion et al., [CC0](https://creativecommons.org/publicdomain/zero/1.0/), [Zenodo mirror](https://zenodo.org/records/4256859) | Multiple chunk indexes. An independent read also found 602 missing positions in 355 rows. | X [208, 272), Y [448, 512). 40,228 events, including 4,578 in channels [455, 475). |

Neither region supplies a complete native BCF map for the registered workflow.
We also lack an independent image-to-detector transform or measured checkpoints.
A shared image size cannot establish that relationship. Use the
[practice map](https://purejsimage.com/scientific/registered/) to try alignment.
