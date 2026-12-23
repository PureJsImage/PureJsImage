# Scientific Raster Explorer data

The instrument files below have their own licenses. Keep the credits and
license links with copies and describe changes when sharing a rendering.
The code license does not cover the measurements. All indices start at zero.

## HeLa section

Florina Marxer, Carlos Sanchez-Cano, Marta Gallego, Tomasz Wrobel,
Wolfgang J. Parak, Rainer Hillenbrand and Martin Schnell (2025).
[Infrared nano-spectroscopy of single cell sections at the ultrastructural level, dataset](https://doi.org/10.5281/zenodo.15789575).
Zenodo, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
[Version record](https://zenodo.org/records/15789575) and
[file metadata](https://zenodo.org/api/records/15789575) checked 2026-12-20.

[Open the surface](/scientific/?sample=hela) or download
[hela-z.gsf](hela/hela-z.gsf). The file is the unmodified Z topography
member with a shorter name. The s-SNOM scan covers a section of a cultured
cell line. The header contains scan parameters and no personal identifiers,
operator names or file paths. The image has no text overlay.

- Archive [SNOM - HeLa.zip](https://zenodo.org/records/15789575/files/SNOM%20-%20HeLa.zip?download=1),
  1,018,979,977 bytes. Zenodo lists MD5 `3b80ada48f06e996a62e0fa5aee202d9`.
  We checked the member and central directory only. No separate license or
  README entry was present in that directory.
- Exact member `SNOM - HeLa/Hela1/SNOM/1660wavenumber/2021-10-26 153525 PH cellfound/2021-10-26 153525 PH cellfound Z raw.gsf`.
- Bytes 226757905 through 227004965 inclusive contain the 139-byte local
  header and 246,922 compressed bytes. Range SHA-256
  `d90f526342ee15e3b4de6d03d3708558bdc26903fe7d829ca93859ff335c1be1`.
  Member CRC32 `57a14f54`, 360,324 extracted bytes, SHA-256
  `78606caae4d42d2d9cdb00ff7f84251f5f6f9b8cabc0851354dcb9028a2968a8`.
- The 300 × 300 grid covers 25 × 25 µm. X and Y offsets are 39.08 and
  26.87 µm. The record describes heights in nm. The GSF header says
  `ZUnits=m`. The pins multiply metres by 10⁹. No baseline was subtracted.
  The initial palette uses the 1st and 99th percentiles with relief shading.
  The full span is 141.596729 nm.
- NumPy read the little-endian float32 array at byte 324. At (144,81)
  and (81,144) the heights are 1.3661323237101897e-6 and
  1.3583223790192278e-6 m. [Repeat with the GSF reader](/scientific/gsf/#cell).

## Apple skin and flesh

Maciej Jurewicz, Bartosz Świderski, Paulina Lipińska and Sylwia Stachowiak
(2026). [Sample Hyperspectral Apple Skin and Flesh Dataset (SFTCI study)](https://doi.org/10.5281/zenodo.20719557).
Zenodo v1.0, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
[Version record](https://zenodo.org/records/20719557) and
[file metadata](https://zenodo.org/api/records/20719557) checked 2026-12-20.

[Open the cube](/scientific/?sample=apple). This is the complete **published
sample**. The authors restrict access to the larger study. We copied the
two unmodified files below and omitted the annotations and side files,
including a local path. The data file uses a .bin suffix for static hosting.
Save it as `square` alongside `square.hdr`.

| File | Bytes | Zenodo MD5 | SHA-256 |
| --- | ---: | --- | --- |
| [square](apple/square.bin) | 1,966,080 | `6a0d8a9fdceb28ab00a10a608c8af417` | `d8613fd203822c09b4b079c6966ba3a8824a379c3cfb9a2902a7bf5e14b8a7ee` |
| [square.hdr](apple/square.hdr) | 991 | `cfee4a17f09ac1d98a5bf09c1c38ac7a` | `f3265d442f40fb2c06130a5e02482d323f7582b6d9fe90e12a60cf8580ad733c` |

The original has 120 planes, each 64 × 64, stored as little-endian float32
in BSQ order. The data record describes 400 to 1000 nm. The ENVI header gives
the centers without a unit, so use indices. Each displayed band starts with
a separate percentile stretch. Compare the raw values on the common scale
in the plot. No class or calibrated reflectance is inferred. NumPy indexing
at [band, y, x] = [0, 19, 51] gives −0.0005483059212565422.
[Read both spectra in Node.js](/scientific/envi/#apple).

## Manual nuclei

Johanna Jukkala and Guillaume Jacquemet (2023).
[ZeroCostDL4Mic, Stardist 2D example training and test dataset (light)](https://doi.org/10.5281/zenodo.7949940),
Zenodo v1, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
[Image 76 source files and rights](patches/SOURCES.md), checked 2026-12-20.

[Open the two classes](/scientific/?sample=nuclei). From the 1024 × 1024
manual mask, take x and y in [80,336). Set every positive ID to 1 and leave
background at 0. The result has 19,037 foreground pixels, independently counted
with tifffile and NumPy. Only the [patch demo](/scientific/patches/#image76)
retains the individual labels. This is a human annotation, with no model step.

- [foreground.dat](nuclei/foreground.dat), 65,536 bytes of uint8, SHA-256
  `446f9117129b0dcaf9c89e3790ceb5d8a23011fe060a684d2bd342a127a6fdea`.
- [foreground.hdr](nuclei/foreground.hdr), 495 bytes, SHA-256
  `e34941767d6d354f4e0a49e95b3c878c8ff56b5deea8ca1ba50735cbdf279807`.

## Regeneration and other acquisitions

Use the Node version in .nvmrc and run
`node scripts/real-demos/rasters.ts /path/to/cache` from the library root.
This checks or fetches one HeLa range and both apple files. It also uses the
checked-in Image 76 pair. A changed size or digest stops the run.
[Independent reference cases](https://github.com/PureJsImage/PureJsImage-corpus/blob/bd50fbaaefea64d7520c774496865cdeca13915b/docs/ORACLES.md#original-demo-files)
record the source measurements.

The other demos have their own files and instructions.

- [Hubble F656N cutout and coordinate mapping](eagle/SOURCES.md)
- [Leica dendrites stack and conversion](leica/SOURCES.md)
- [Alloy detector crop and complete EDAX pair](alloy/SOURCES.md)
- [Apollo 17 image and stored spectrum](lunar/SOURCES.md)
- [Strontium titanate diffraction frames](merlin/SOURCES.md)

## Browser previews

The [sample library](/demo/) thumbnails show the initial browser views.
PureJsImage took the largest centered square in each canvas and resized
it to 116 × 116. The apple screenshot includes its graph and two pins.
These previews use display colors. Use the inputs above for measurements.
The credits and [CC BY 4.0 license](https://creativecommons.org/licenses/by/4.0/)
for each source also apply to its preview.

| Preview and credit | Bytes | SHA-256 |
| --- | ---: | --- |
| [HeLa](hela/thumb.webp), Marxer et al. | 4,046 | `258827628380d4199e5a4c9c635b65a76f84b1e3c7fce5d8502924603f186c42` |
| [Apple band 32](apple/thumb.webp), Jurewicz et al. | 2,372 | `261c15b82935158f756838470c693808ac100dc4bab1c1b485c2b5597e4e944c` |
| [Apple screenshot](apple/comparison.jpg), Jurewicz et al. | 141,690 | `5a2491778a30534e7aff72b2607b1766fbc92c3dd85f3a3cc49c221b5ff2575a` |
| [Dendrites](leica/thumb.webp), © Peter Zentis, University of Cologne | 2,932 | `b630e86ecfc495cdcec61a637e26301d27e56fad77614df1a8683a3cdd7c10a7` |
| [Image 76](patches/thumb.webp), Jukkala and Jacquemet | 6,014 | `13a7bf91add805cfde7af1e4879cf47481b8293ce36d74acc76d089b03fa607f` |
| [Alloy](alloy/thumb.webp), Kozlík | 4,710 | `e414c412eddb21219742999d899df373cdc877dd8d0d9ffda6b82ff7e4f15f04` |

Run `npm run docs:build` and serve `benchmark/.tmp/docs-site` on localhost.
For port 4321, run `node scripts/real-demos/previews.ts http://127.0.0.1:4321`.
It uses the installed Chrome. Browser, font and image encoder versions can
change preview bytes. Review new renderings before updating these digests.

The [homepage height example](/#measure-heights) shows
[hela/heights.webp](hela/heights.webp), 29,564 bytes, SHA-256
`3a8d744fb9fbbe856711309fcc85838649c8a4d2c23cc92228cab9ae9d1d6e87`.
`node scripts/render-hela-heights.ts` reads the unchanged `hela-z.gsf` with
PureJsImage. It uses viridis colors from the 1st to the 99th percentile and
relief shading (azimuth 315°, elevation 45°, strength 0.5), then resizes the
300 × 300 grid to 600 × 600 with Lanczos. The page draws the two measured
points over the image. Scan by Marxer et al. under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

## Practice data

The synthetic fixtures below do not contain or derive from third-party measurements.
They keep a known surface, calibrated spectral bands, declared classes and a
scaled three-plane cube available for testing.

## `synthetic-afm.gsf`

- Format source: [Gwyddion Simple Field 1.0 specification](https://gwyddion.net/documentation/user-guide-en/gsf.html)
- Geometry: 128 × 96 float32 height samples
- Physical extent: 12.8 µm × 9.6 µm, stored in the specification's required base unit of metres
- Signal: one Gaussian mound plus deterministic terraces and scan drift
- SHA-256: `9795b050c26f4a6876f12cb4ef02e64047c36674291ef7bb38208a223a377ba1`

## `synthetic-hyperspectral.hdr` + `synthetic-hyperspectral.bin`

- Format source: [ENVI Image Files](https://www.nv5geospatialsoftware.com/docs/ENVIImageFiles.html)
  and [ENVI Header Files](https://www.nv5geospatialsoftware.com/docs/enviheaderfiles.html)
- Geometry: 96 × 64 × 16 bands
- Storage: little-endian uint16, band-interleaved-by-line (BIL)
- Spectral axis: 16 nonuniform channel centers from 450 to 910 nm with deterministic material-like absorption curves
- Header SHA-256: `7df267bb54ee07e4b85e86af876bab5b391651c911e21432ae79d2cd1304c6f2`
- Binary SHA-256: `7247ddce5508856f417ca46333ab5f13ed4eaee5ccda52de83490db46c2e5881`

## `synthetic-classification.hdr` + `synthetic-classification.dat`

- Format source: [ENVI Classification Files](https://www.nv5geospatialsoftware.com/docs/enviclassificationfiles.html)
- Geometry: 160 × 120, one uint8 class band in BSQ order
- Classes: four deterministic categories with declared names and exact RGB lookup colors
- Header SHA-256: `9e91490f92eca3207aa52b10e0725293b7465efdba544ebffca7aab8799b02cc`
- Binary SHA-256: `f3fc0c4dd143a6aca90ccdfcf1a633a8e4489e84a78317056ba47521c2087539`

## `synthetic-cube.fits`

- Format source: [NASA/GSFC FITS Standard](https://fits.gsfc.nasa.gov/fits_standard.html)
- Geometry: 128 × 96 × 3 signed int16 stored samples
- Physical scaling: `BSCALE = 0.25`, `BZERO = 100`
- Storage: primary image array with big-endian samples and 2880-byte header/data alignment
- SHA-256: `796a0ae06ee02463bee6fecab8ea0a51be32df5001f0d3ddc077c497b2a03993`

## `ct-phantom.dcm`

- Format source: [DICOM PS3.10](https://dicom.nema.org/medical/dicom/current/output/html/part10.html)
- Content: a computed CT slice of a water cylinder in air with a bone, a fat and an air insert. No patient data
- Geometry: 128 × 128 signed int16 stored samples, 2 mm apart
- Rescale: slope 1 and intercept -1024 give 0 HU for water, 1000 for bone, -100 for fat and -1000 for air
- SHA-256: `2e8cf3d0ed141cc0e77667517f1debada13bdc2c5be29b5581f7c4b1a0b5cc6d`

Regenerate just the synthetic fixtures from the repository root:

```sh
npm run demo:scientific:generate
```

The generator is `scripts/generate-scientific-demo-data.ts`. Reviewers can compare regenerated
bytes directly with the committed files; no network access is used.
