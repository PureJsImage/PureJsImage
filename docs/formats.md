# Formats

What PureJsImage reads and writes. The [index](index.md) has one line for each format.

## Supported formats

<!-- capabilities:formats:start -->
PureJsImage reads **14 image formats** and writes 13 of them. It also has **140 scientific readers** and **36 geographic raster readers**. All of them are TypeScript code in this repository. None needs a native binary.

| Group | Count | Formats |
| --- | ---: | --- |
| [Web images](#image-codecs) | 6 | JPEG, PNG, WebP, AVIF, JPEG XL, GIF |
| [Other image formats](#image-codecs) | 8 | BMP, TIFF, ICO, JPEG 2000 / JP2, Radiance HDR / RGBE, QOI, Netpbm and PFM, TGA / TARGA |
| [Experimental](#image-codecs) | 2 | HEIF / HEIC, PSD / PSB |
| [Common raster and whole-slide](https://purejsimage.com/scientific-formats/#common-raster-whole-slide) | 27 | DNG, OpenEXR, PNG, JPEG, WebP, BMP, JPEG 2000 / JP2, TIFF, OME-TIFF, OME-Zarr, Aperio SVS, Imaris IMS, Leica LIF, Nikon ND2, Zeiss CZI, Hamamatsu NDPI, BigDataViewer HDF5, Zeiss LSM, Leica SCN, FLIR radiometric JPEG, ScanImage TIFF, Philips TIFF, Micro-Manager multipage TIFF, DeltaVision DV, Olympus OIR, Ventana BIF, MIRAX MRXS |
| [Electron microscopy](https://purejsimage.com/scientific-formats/#electron-microscopy) | 22 | Gatan DigitalMicrograph, FEI/Thermo TIA SER, FEI/Thermo TIA EMI, NCEM EMD 0.2, FEI/Thermo Velox EMD, Delmic Odemis HDF5, HyperSpy HSpy, HyperSpy ZSpy, Oxford H5OINA, Oxford EBSP, Cryo-EM EER, EMPAD XML + RAW, EDAX TEAM / Genesis, FEI / Thermo MLA xpoints, Bruker BCF, NanoMegas ASTAR blockfile, Quantum Detectors Merlin MIB, Phenom ELID EDS, SEMPER UNF, TVIPS recording, Panta Rhei PRZ, Dectris ARINA |
| [AFM, SPM, and surface metrology](https://purejsimage.com/scientific-formats/#afm-spm-surface-metrology) | 24 | Gwyddion Simple Field, Nanonis SXM, Igor Binary Wave v5, Digital Surf SUR/PRO, X3P surface exchange, Nanonis 3DS, Gwyddion GWY, Bruker NanoScope raw images, Nanosurf NID, JPK image TIFF, Zygo MetroPro DAT, Alicona AL3D, BCR float heights, FRT MicroProf, NT-MDT scanned height, Molecular Imaging MI, Wyko OPD, Sensofar PLU, Sensofar PLU-X, Keyence VK3, VK4 and VK6, ISO 25178 SDF, Zygo DATX, Olympus LEXT, Bruker OPDx |
| [Medical and volume interchange](https://purejsimage.com/scientific-formats/#medical-volume-interchange) | 17 | MRC/CCP4, NRRD, MetaImage MHD/MHA, NIfTI-1/2, DICOM Part 10 Image, FreeSurfer MGH / MGZ, AFNI HEAD + BRIK, MINC2, VASP CHGCAR, XCrySDen XSF, OpenDX, VTK XML ImageData, Philips PAR + REC, SEG-Y, DSN6 / BRIX, Gaussian Cube, MINC1 stored voxels |
| [Astronomy](https://purejsimage.com/scientific-formats/#astronomy) | 8 | FITS, ASDF, XISF, Astronomy Zarr, NASA PDS4, NASA PDS3, VICAR, USGS ISIS3 |
| [Weather, radar and satellite](https://purejsimage.com/scientific-formats/#weather-radar-satellite) | 5 | ODIM_H5 radar, GRIB2, NEXRAD Level II, Sentinel-1 SAFE, GRIB edition 1 |
| [Spectroscopy and detector interchange](https://purejsimage.com/scientific-formats/#spectroscopy-detector-interchange) | 27 | ENVI, CBF/imgCIF, Lispix RPL/RAW, EMSA/MAS spectrum, Tofwerk fibTOF, imzML + IBD, EIGER NXmx, ESRF EDF, ADSC SMV, Becker & Hickl SDT, Princeton Instruments SPE 3, PicoQuant PTU, Andor SIF, Prophesee EVT3, MAR345, Bruker SFRM, Renishaw WiRE WDF, ANG/CTF orientation map, HORIBA Jobin Yvon LabSpec XML, TriVista spectra, Bruker SPX, Hamamatsu streak camera IMG, KappaCCD KCD, GE ADEPT detector, FIT2D array, FIT2D mask, MPA coincidence map |
| [Raw numeric interchange](https://purejsimage.com/scientific-formats/#raw-numeric-interchange) | 10 | HDF5, NumPy NPZ, NetCDF-4, NeXus NXdata, MATLAB v7.3, MATLAB Level 5, N5, Neuroglancer precomputed, Zarr, NumPy NPY |
| [Geographic rasters](scientific-datasets.md#geographic-rasters) | 36 | GeoTIFF, GeoZarr, Image plus world file, ENVI, Esri ASCII Grid, SRTM HGT, Classic NetCDF / CF, NetCDF-4 / CF, Golden Software Surfer, GRASS ASCII Grid, GXF, ISG geoid grid, Leveller, Terragen, Japanese DEM, NRCan BYN, NOAA GTX, NTv2, Raster Matrix Format, ERDAS IMAGINE, Bathymetric Attributed Grid, National Imagery Transmission Format, PCIDSK, BSB, EHdr, ER Mapper, ERDAS LAN, PCRaster, FARSITE LCP, Northwood GRC, Northwood GRD, Vaisala IRIS CAPPI, USGS DEM, DTED Level 0, Sentinel-2 Level-2A SAFE, Landsat Collection 2 Level-2 |

The first three rows are codecs for the [image pipeline](image-pipeline.md#ordinary-image-pipeline). The next 8 are [scientific readers](scientific-datasets.md#scientific-datasets) that return the original numeric samples. The last row uses the [geographic API](scientific-datasets.md#geographic-rasters). A format can appear in more than one row, so the counts do not add up to a number of unique formats.

<a id="stable-ordinary-codecs"></a>
<a id="experimental-codecs"></a>

### Image codecs

| Format | Read | Write | Animation | Optional WASM |
| --- | --- | --- | --- | --- |
| [JPEG](codecs/jpeg-codec-support.md) | Yes | Yes | No | [Baseline and progressive read; baseline write](https://purejsimage.com/api/#wasm-acceleration) |
| [PNG](codecs/png-codec-support.md) | Yes | Yes | Yes | [8-bit read/write](https://purejsimage.com/api/#wasm-acceleration) |
| [WebP](codecs/webp-codec-support.md) | Yes | Yes | Yes | [Lossy decode; lossless steps](https://purejsimage.com/api/#wasm-acceleration) |
| [AVIF](codecs/avif-codec-support.md) | Yes | Yes | Yes | [Selected 8-bit and 10-bit still decode](https://purejsimage.com/api/#wasm-acceleration) |
| [JPEG XL](codecs/jpegxl-codec-support.md) | Yes | Yes | Separate API | No |
| [GIF](codecs/gif-codec-support.md) | Yes | Yes | Yes | No |
| [BMP](codecs/bmp-codec-support.md) | Yes | Yes | No | No |
| [TIFF](codecs/tiff-codec-support.md) | Yes | Yes | No | No |
| [ICO](codecs/ico-codec-support.md) | Yes | Yes | No | No |
| [JPEG 2000 / JP2](codecs/jpeg2000-codec-support.md) | Yes | No | No | No |
| [Radiance HDR / RGBE](codecs/hdr-codec-support.md) | Yes | Yes | No | No |
| [QOI](codecs/qoi-codec-support.md) | Yes | Yes | No | No |
| [Netpbm and PFM](codecs/netpbm-codec-support.md) | Yes | Yes | No | No |
| [TGA / TARGA](codecs/tga-codec-support.md) | Yes | Yes | No | No |
| [HEIF / HEIC (experimental)](codecs/heif-codec-support.md) | Yes | No | Read only | No |
| [PSD / PSB (experimental)](codecs/psd-codec-support.md) | Yes | No | No | No |

Click a format for its full support list, or see the [codec support matrix](https://purejsimage.com/codecs/). Read and write cover the cases listed there. Experimental codecs need a separate import and are excluded from `allCodecs`.

WASM is optional and covers only the work shown. Everything else runs in TypeScript. A separate accelerator runs Lanczos 3 and box downscaling for 8-bit RGB and RGBA. [Setup, supported cases and fallback behavior](https://purejsimage.com/api/#wasm-acceleration).

<details>
<summary>What each image codec covers</summary>

- **[JPEG](codecs/jpeg-codec-support.md):** 8-bit baseline and progressive, grayscale, RGB and CMYK. Supports lossless turns and aligned crops on grayscale and YCbCr. Gain maps use the HDR API.
- **[PNG](codecs/png-codec-support.md):** 1–16-bit PNG and APNG decode. Still and animated 8/16-bit grayscale, RGB and RGBA output. Exact still palettes and optional color reduction for 8-bit PNG and APNG.
- **[WebP](codecs/webp-codec-support.md):** Static and animated lossy, lossless and near-lossless output with alpha. Optional low-memory lossy encoding.
- **[AVIF](codecs/avif-codec-support.md):** Reads 8/10/12-bit stills, spatial layers and supported animations. Writes stills, grids and animations. Use purejsimage/hdr for PQ and HLG output.
- **[JPEG XL](codecs/jpegxl-codec-support.md):** Lossless and lossy stills, exact JPEG recovery, native precision and HDR gain maps. Separate animation APIs with experimental lossy writing.
- **[GIF](codecs/gif-codec-support.md):** Any frame or every animated frame; static and animated output with 256-color palettes.
- **[BMP](codecs/bmp-codec-support.md):** Common Windows/OS2 and palette/RLE inputs; 24-bit RGB or 32-bit RGBA output.
- **[TIFF](codecs/tiff-codec-support.md):** Classic TIFF/BigTIFF, strips, tiles and pages. Scientific, OME and whole-slide APIs are separate.
- **[ICO](codecs/ico-codec-support.md):** One selected PNG or DIB icon on read; multi-size icon output. No CUR.
- **[JPEG 2000 / JP2](codecs/jpeg2000-codec-support.md):** Static JP2 and experimental JPH and raw HTJ2K, 1-16 bits. No JPX or encoding.
- **[Radiance HDR / RGBE](codecs/hdr-codec-support.md):** RGBE decode to float32 RGB and RGBE output. No XYZE.
- **[QOI](codecs/qoi-codec-support.md):** QOI v1 RGB/RGBA still images.
- **[Netpbm and PFM](codecs/netpbm-codec-support.md):** PBM, PGM, PPM, PAM and float32 PFM; one image per file.
- **[TGA / TARGA](codecs/tga-codec-support.md):** Palette, grayscale and RGB/RGBA inputs, including RLE; RGB/RGBA output.
- **[HEIF / HEIC (experimental)](codecs/heif-codec-support.md):** Opt-in stills, thumbnails and selected HEVC sequences. Patent notice below.
- **[PSD / PSB (experimental)](codecs/psd-codec-support.md):** The finished picture and each layer of Photoshop files. Read only.

</details>
<!-- capabilities:formats:end -->

### HEIF and HEIC

Experimental HEIF/HEIC is available only from `purejsimage/codecs/experimental/heic`. It remains
excluded from `allCodecs` because HEIC commonly carries HEVC/H.265 content that may be subject to
third-party patent rights. The project’s MIT license grants no third-party patent rights. Users and
distributors, including commercial products and services, must evaluate their own licensing obligations.

To add HEIC to an existing library, pass `[...allCodecs, experimentalHeicCodec]` to
`createImageLibrary`. Version 0.24.0 adds embedded previews
and timed HEIC sequences. Use [`resolutionLevel: 1`](codecs/heif-codec-support.md#open-a-phone-photo-or-its-embedded-preview)
for the largest linked preview of a photo. A sequence opens on its cover photo
if present, otherwise on its first visible frame. Use
[`frame: 0` or `animated: true`](codecs/heif-codec-support.md#select-a-sequence-frame-or-export-an-animation)
to select that first frame explicitly or convert the sequence to APNG, GIF or WebP.
The decoder handles intra pictures and some single-reference P pictures.
