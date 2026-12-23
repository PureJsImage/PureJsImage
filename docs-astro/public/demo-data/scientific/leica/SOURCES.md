# Dendrites, one series from Project007.lif

© Peter Zentis, University of Cologne (2022).
[Leica lif-file which does not open well with bioformats](https://doi.org/10.5281/zenodo.6606445).
Zenodo, version 1. [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
PureJsImage extracted the first stack into a new LIF, removed other series and
project details, and rendered one plane for a preview. The samples are unchanged.

## Original

The [Zenodo record](https://zenodo.org/records/6606445) lists
[Project007.lif](https://zenodo.org/records/6606445/files/Project007.lif?download=1)
as its only file. Its MD5 is `99592d443bcd98fac0cc22ccb2c6f50b`.
The [OME mirror](https://downloads.openmicroscopy.org/images/Leica-LIF/zenodo-6606445/)
includes a [file-specific credit](https://downloads.openmicroscopy.org/images/Leica-LIF/zenodo-6606445/readme.txt)
and the [license](https://downloads.openmicroscopy.org/images/Leica-LIF/zenodo-6606445/COPYING).
Checked on 2026-12-20 against the corpus case
[`scientific/lif/project007-lif`](https://github.com/PureJsImage/PureJsImage-corpus/blob/03dfd93767c9af2b0022bf9def5760f4f571562a/catalog/cases/scientific/scientific-lif-project007-lif.json).

| File or block | Bytes | SHA-256 |
| --- | ---: | --- |
| Project007.lif | 111,643,445 | `a4bc49b2fb9f1adf3a66872d01e1450db1d898fc7f4d2386aefa28836c2ec419` |
| MemBlock_2642 samples | 7,340,032 | `3747a10930e3fa5cfa1f8ade4dfa0bb7d4d9b82a95724debfffd1abeea63729d` |
| dendrites.lif | 7,348,999 | `887e69dff733f5c89cd967fdb9e5d135ee4a8dee64844120587728dbc45ec9be` |
| dendrites.lif.gzip | 1,525,551 | `4c607c4d45d4cf10602bf78119bba5df1d133a6be568ebdbbe96cde0c9780d16` |
| dendrites.webp | 51,582 | `1f79c40afff44b620b7eb45cd220aa442033b70ab1b6d8352acfa3a4be07338a` |

## Rebuild from the original

From the PureJsImage checkout, use the Node version in `.nvmrc`. Keep the
original in a separate cache and skip the download if it is already present.

```sh
cache="$(mktemp -d)"
curl -fL --max-filesize 111643445 -o "$cache/Project007.lif" \
  'https://zenodo.org/records/6606445/files/Project007.lif?download=1'
node scripts/real-demos/leica.ts "$cache/Project007.lif"
```

The script checks the full source SHA-256 and matches the first series,
**Cell 1 Dendrites zoom 1.5**, to its memory block. It rebuilds the LIF v2
header with a credit comment, the series name, the original
`ImageDescription`, the empty project memory block and the selected block.
It omits the local path, unique IDs, timestamps, attachments, child records
and other series, including the merged image discussed in the deposit.
A visual review of the 28 planes found no faces or burned-in text.

Bytes [719965, 8059997) hold uint8 intensities in Z, C, Y, X order.
The WebP uses the same display function as the browser for channel 1,
Z plane 3. Its square-root contrast and WebP quality 90 affect the preview
only. Read measurements from the LIF. PureJsImage writes an additional
`README.txt` beside the Zarr metadata for exports of the built-in example.

## Independent check

The [corpus oracle](https://github.com/PureJsImage/PureJsImage-corpus/blob/03dfd93767c9af2b0022bf9def5760f4f571562a/oracles/verify_ome_export.py)
parses the original XML and memory records, checks stored chunks, then
reopens the group with Zarr Python. NumPy 2.5.5 and Zarr 3.4.2 matched
all 7,340,032 samples for exports from both the original and the extract.
The C, Z, Y, X uint8 array has SHA-256
`fd4b7f126b4caf9d98a1cfa892c931305e8ef3b605f4f68e6ef88048d646aef8`.
Channel 1, Z=3, Y=256, X=[256, 260) gives 85, 57, 98 and 117.

| Axis | Length | Origin (m) | Step (m) |
| --- | ---: | ---: | ---: |
| Z | 7 | 1.730563e-5 | 9.999285e-7 |
| Y | 512 | -3.950999e-5 | 2.407356164383562e-7 |
| X | 512 | -1.629532e-5 | 2.407356164383562e-7 |

The labels in order are Leica/DAPI (dsDNA bound), Leica/ALEXA 488,
Leica/ALEXA 546 and Leica/ALEXA 647. The LIF uses named lookup tables.
The exported channel colors default to white. Keep the full source for
acquisition details and consult `purejsimage.json` for each conversion decision.
