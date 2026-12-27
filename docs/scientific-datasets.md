# Scientific datasets, geographic rasters and large images

The readers that return original values, and the tools around them. Start with
[Find out what a file is and read its values](inspect.md) for the short version.

## Viewing large images

The [whole-slide viewer](https://purejsimage.com/wsi/) can fetch just the tiles you zoom in on.
In this session it read 11.4 MiB from a 1.98 GiB pathology slide.

<p align="center">
  <a href="https://purejsimage.com/wsi/">
    <img src="../docs-astro/public/assets/readme/whole-slide-viewer.jpg" alt="Whole-slide viewer showing a 131,472 × 51,113 pathology slide from a 1.98 GiB Aperio SVS file after fetching 11.4 MiB, 0.562% of the source, for the displayed viewport" width="100%">
  </a>
</p>

[Raster X-Ray](https://purejsimage.com/xray/) connects an output block or tile to its recorded
reads and file ranges. Use it to see which parts of a large source an operation reads.

[Whole-slide demo](https://purejsimage.com/wsi/) · [OME-Zarr demo](https://purejsimage.com/ome-zarr/) ·
[How Raster X-Ray tracks reads](execution-evidence.md) · [Tile memory model](contracts/tile-memory-model.md)

## Measure heights in a scientific file

In this atomic force microscope scan of a HeLa cell section, point `(144, 81)` is **7.81 nm**
higher than `(81, 144)`. PureJsImage reads the heights in metres directly from the GSF file.
[Move the two points on the scan](https://purejsimage.com/scientific/?sample=hela) or
[read the GSF guide](https://purejsimage.com/scientific/gsf/#cell).

<details>
<summary>Run the measurement in Node.js 22.18 or newer</summary>

Download the [HeLa height map](https://purejsimage.com/demo-data/scientific/hela/hela-z.gsf) as `hela-z.gsf`
([Marxer et al.](https://doi.org/10.5281/zenodo.15789575), CC BY 4.0). Save this as `heights.mts`.

```ts
import { measureScientificPlane } from 'purejsimage/scientific'
import { createScientificPathContext } from 'purejsimage/scientific/node'
import { gsfReader } from 'purejsimage/scientific/readers/gsf'

const file = await gsfReader.open(await createScientificPathContext('hela-z.gsf'))
try {
  const field = await file.openDataset('surface')
  // A 1 × 1 region holds one pixel, so its mean is the height stored there.
  async function height(x: number, y: number) {
    const { mean } = await measureScientificPlane(field, {
      plane: { displayAxes: ['x', 'y'], fixedIndices: [] },
      x, y, width: 1, height: 1, statistics: { mean: true },
    })
    if (mean === undefined) throw new Error(`No height at (${x}, ${y})`)
    return mean
  }
  const a = await height(144, 81)
  const b = await height(81, 144)
  console.log(a.toExponential(), b.toExponential(), 'm')
  console.log(((a - b) * 1e9).toFixed(2), 'nm')
} finally {
  await file.close?.()
}
```

Run `node heights.mts` to print the two heights in metres and their difference in nanometres.

```text
1.3661323237101897e-6 1.3583223790192278e-6 m
7.81 nm
```

</details>

## Scientific datasets

[Inspect an unfamiliar file, preview a plane or scan a folder](image-inspector.md)
with version 0.29.0 or newer. The guide includes a small directory of real examples and test controls.

**Scientific measurements.** [Measure a Raman ratio](https://purejsimage.com/scientific/raman/),
[verify the saved result](https://purejsimage.com/scientific/reproducibility/) or
[convert a Leica LIF stack to OME-Zarr](https://purejsimage.com/scientific/ome-zarr-writing/).
Install `purejsimage` and use the [CLI](https://purejsimage.com/cli/) or
`purejsimage/analysis/measurements` to [plan, run and verify a measurement](https://purejsimage.com/scientific/measurements/).
See the [offline examples](measurement-jobs.md).

[Align a microscope image with an EDS map](https://purejsimage.com/scientific/registered/),
count native detector pixels and [stitch overlapping patches](measurement-patches.md).
Import these tools from `purejsimage/analysis/measurements/registered`.

**Astronomy processing.** [Stack seven TESS exposures](astronomy-stack.md#stack-seven-tess-exposures),
[measure a star](astronomy.md#measure-a-star) or [open your own FITS cube](https://purejsimage.com/astronomy/cube/).
Install `purejsimage` and import `purejsimage/scientific/astronomy` to
[extract a spectrum and write a FITS channel](astronomy.md#use-the-astronomy-module-in-a-separate-project).
See the [validation and performance report](../benchmark/astronomy/README.md).

If you measured scaled Float64 FITS images with 0.22.0, repeat the measurements
from the original files. Version 0.23.0 applies `BSCALE` and `BZERO` to those samples.

[Explore Hubble images](https://purejsimage.com/astronomy/) or
[plot a planet transit](https://purejsimage.com/astronomy/tess/) from a real TESS table.
The [astronomy guide](https://purejsimage.com/scientific/astronomy/) covers compressed FITS,
writing numeric FITS images, ASDF arrays, XISF and labeled Zarr sky cubes.
For the repository example, use Node.js 26 with a source checkout. Run `npm ci`, `npm run build`, then
`node benchmark/astronomy/example.ts` to export a [Whirlpool Galaxy cutout](../benchmark/astronomy/example.ts)
as both a numeric FITS image and a color PNG.

[Scientific format table](#scientific-readers) ·
[Scientific explorer](https://purejsimage.com/scientific/) ·
[4D-STEM explorer](https://purejsimage.com/4d-stem/) ·
[PureJsImage Lab for electron microscopy](https://lab.purejsimage.com/)

Scientific readers preserve labeled axes, calibration, native sample types, and the ability to read
only the parts you need. Numeric data becomes display pixels only when an application explicitly
chooses a range, palette, slice, or projection.

```ts
import { FileSource } from "purejsimage";
import { createScientificLibrary } from "purejsimage/scientific";
import { omeTiffReader } from "purejsimage/scientific/readers/ome-tiff";

const science = createScientificLibrary({ readers: [omeTiffReader] });
const document = await science.open({
  primary: {
    id: "input",
    name: "input.ome.tif",
    source: await FileSource.open("input.ome.tif"),
  },
});
try {
  const first = document.datasets[0];
  if (!first) throw new Error("No scientific dataset found");
  const dataset = await document.openDataset(first.id);
  console.log(dataset.descriptor.axes); // Choose axes before reading a plane or region.
} finally {
  await document.close?.();
}
```

In a browser, keep the same scientific library and reader imports. Replace the Node `FileSource`
with a `BlobSource` from `purejsimage/browser`, or use the file/companion helpers in
`purejsimage/scientific/browser`. Files with sidecars need those companion resources too.
See the [browser resource guide](scientific-reader-registry.md).

Direct-range readers can request only the source spans needed for metadata, a native-precision
region, a spectrum, a volume plane, or a whole-slide tile. This includes workflows across DM3 and
DM4, TIA SER and EMI, NCEM and Velox EMD, NIfTI, NRRD, MRC, OME-TIFF, Aperio SVS, AFM and surface
metrology, and 4D-STEM data.

The [4D-STEM explorer](four-d-stem-explorer.md#experimental-parallax-phase-preview)
has an experimental offline phase preview for calibrated defocused scans. It uses the
shift-and-deposit and Fourier phase-flip method from Küçükoğlu et al. (2026),
[*Streaming Parallax Imaging and Direct Ptychography for Tuning Defocused, Large-Step 4D-STEM Scans*](https://arxiv.org/abs/2612.22062).

[Scientific format reference →](https://purejsimage.com/scientific-formats/) ·
[Scientific API reference →](https://purejsimage.com/api/#scientific) ·
[Scientific application guide →](application-platform.md) ·
[Scientific corpus results →](scientific-corpus-expansion.md) ·
[OME-Zarr reader and validation policy →](scientific-ome-zarr.md) ·
[OME-Zarr compatibility results →](generated/ome-zarr-compatibility.md) ·
[Reading numeric tiles →](scientific-numeric-tiles.md) ·
[Bounded raster analysis →](bounded-raster-analysis.md)

<!-- package-metrics:scientific-readers:start -->
<!-- Generated by scripts/render-package-metrics.ts. Do not edit this block. -->
<a id="scientific-reader-package-surface"></a>

### Scientific readers

Import the **140 scientific readers** from `purejsimage/scientific/readers/*`. The [format table](formats.md#supported-formats) lists them by field.

Find imports and supported variants in the [scientific format reference](https://purejsimage.com/scientific-formats/), the [API reference](https://purejsimage.com/api/#scientific), and the machine-readable [capability manifest](../capabilities/manifest.json).

The browser explorer includes sample files for Gwyddion Simple Field (`purejsimage/scientific/readers/gsf`), ENVI (`purejsimage/scientific/readers/envi`), FITS (`purejsimage/scientific/readers/fits`), MRC/CCP4 (`purejsimage/scientific/readers/mrc`), CBF/imgCIF (`purejsimage/scientific/readers/cbf`). For other files, its generic tab uses the filename and media type to select likely readers, then checks a limited number of bytes to confirm the format. You can also select a reader yourself.
<!-- package-metrics:scientific-readers:end -->

## Geographic rasters

Use `purejsimage/geo` with explicit readers from `purejsimage/geo/readers` when coordinates and
spatial reference are part of the operation. Displaying a TIFF through the ordinary pipeline does
not by itself apply its georeferencing or reproject it.

Ordinary GeoTIFFs opened through `tiffReader` expose a typed
`dataset.descriptor.spatialReference` with CRS identity/citation, pixel-to-model affine, inverse
when invertible, model bounds, pixel interpretation, nodata, and GeoTIFF source metadata.
`readPlane()` regions remain raster pixel coordinates.

For Cloud Optimized GeoTIFF workflows, `inspectCog()` reports container, IFD/SubIFD, tile,
overview, compression, and sample layout plus likely structural issues. The checked
[COG compatibility matrix](tiff-cog-compatibility.md) distinguishes display-only compression
from native scientific-raster support and includes the simulated-range viewport benchmark.

GeoTIFF and GeoZarr are also available as lazy `GeoRasterDataset` readers under
`purejsimage/geo/readers`. The GeoZarr reader supports v2 and v3 metadata, regular chunks, supported
v3 shards, multiscales, HTTP stores, local directories, and ZIP stores without adding another Zarr
decoder. Band, time, vertical, ensemble, and custom dimensions remain selectable axes.
World-file TIFF, JPEG, and PNG images, georeferenced ENVI, Esri ASCII Grid, and SRTM HGT use the same
geo API, with region-read support that depends on the format.
Classic NetCDF CDF-1, CDF-2 and CDF-5 files with regular rectilinear CF coordinates are available through
`purejsimage/geo/readers/netcdf`. Its `pixelSpace` lists all other
[numeric arrays](netcdf-cf.md#arrays-without-a-grid) for reads by index. Use `purejsimage/geo/readers/netcdf4` for NetCDF-4 root grids
with regular dimension scales. Both readers preserve stored values. On supported
[curvilinear grids](netcdf-cf.md#curvilinear-grids), read longitude and latitude
planes alongside the data.

For satellite images, [find a scene with STAC](satellite-archives.md) or
[select a cloud array](geozarr-reader.md#selecting-cloud-arrays).
The [optical imagery guide](geo-optical.md) shows how to calculate NDVI,
screen for clouds and read surface temperatures from selected windows.

[Geographic format table](#geographic-raster-compatibility) ·
[Geo raster architecture →](geo-architecture.md) ·
[GeoZarr reader →](geozarr-reader.md) ·
[Contained geo formats →](geo-contained-formats.md) ·
[Terrain grids →](geo-terrain-grids.md) ·
[NetCDF and CF grids →](netcdf-cf.md)

<!-- geo-capabilities:compatibility:start -->
<!-- Generated from capabilities/geo-manifest.json. Do not edit directly. -->
### Geographic raster compatibility

| Format | Local | Remote | Region | Multiscale | Reprojection |
| --- | --- | --- | --- | --- | --- |
| GeoTIFF | Yes | Yes | Yes | Yes | Yes |
| COG behavior | Yes | Yes | Yes | Yes | Yes |
| GeoZarr | Yes | Yes | Yes | Yes | Yes |
| Image plus world file | Yes | Yes | Limited | No | Yes |
| ENVI | Yes | Limited | Yes | No | Yes |
| Esri ASCII Grid | Yes | Limited | Limited | No | Limited |
| SRTM HGT | Yes | Limited | Yes | No | Yes |
| Classic NetCDF / CF | Yes | Yes | Yes | No | Limited |
| NetCDF-4 / CF | Yes | Limited | Yes | No | No |
| Golden Software Surfer | Yes | Limited | Yes | No | No |
| GRASS ASCII Grid | Yes | Limited | Yes | No | No |
| GXF | Yes | Limited | Yes | No | No |
| ISG geoid grid | Yes | Limited | Yes | No | No |
| Leveller | Yes | Limited | Yes | No | No |
| Terragen | Yes | Limited | Yes | No | No |
| Japanese DEM | Yes | Limited | Yes | No | Limited |
| NRCan BYN | Yes | Limited | Yes | No | No |
| NOAA GTX | Yes | Limited | Yes | No | No |
| NTv2 | Yes | Limited | Yes | No | No |
| Raster Matrix Format | Yes | Limited | Yes | No | No |
| ERDAS IMAGINE | Yes | Limited | Yes | No | No |
| Bathymetric Attributed Grid | Yes | Limited | Yes | No | No |
| National Imagery Transmission Format | Yes | Limited | Yes | No | No |
| PCIDSK | Yes | Limited | Yes | No | No |
| BSB | Yes | Limited | Yes | No | No |
| EHdr | Yes | Yes | Yes | No | No |
| ER Mapper | Yes | Yes | Yes | No | No |
| ERDAS LAN | Yes | Yes | Yes | No | No |
| PCRaster | Yes | Yes | Yes | No | No |
| FARSITE LCP | Yes | Yes | Yes | No | No |
| Northwood GRC | Yes | Limited | Yes | No | No |
| Northwood GRD | Yes | Yes | Yes | No | No |
| Vaisala IRIS CAPPI | Yes | Limited | Yes | No | No |
| USGS DEM | Yes | Limited | Yes | No | No |
| DTED Level 0 | Yes | Limited | Yes | No | Limited |
| Sentinel-2 Level-2A SAFE | Limited | Limited | Limited | No | Limited |
| Landsat Collection 2 Level-2 | Limited | Limited | Limited | No | Limited |

“Limited” means the feature works and is tested on a small set of files. The geographic API reads
these formats and does not write them. See the [full geographic support table](generated/geo-compatibility.md)
and the [machine-readable manifest](../docs-astro/public/geo-capabilities.json).
<!-- geo-capabilities:compatibility:end -->
