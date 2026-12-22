# Read Tofwerk fibTOF nominal peaks

## Quick Answer

Use `purejsimage/scientific/readers/tofwerk` to read stored nominal peak intensities from a processed fibTOF HDF5 file. Choose a sputter slice and an XY region, or hold X and Y fixed to read a mass spectrum or depth profile. The samples can contain fractions. A slice number does not tell you the depth in nanometers.

## Check one pixel by hand

Unzip the [generated control and TypeScript examples](/measurements/v1/registered-example.zip) in the directory with the [PureJsImage 0.29.0 installation](/cli/#install-from-npm). Use Node.js 26.

```sh
./node_modules/.bin/purejsimage inspect --reader tofwerk --input fibtof.h5
node peaks.ts
```

The generated scan has three slices, four rows, four columns and four nominal peaks. The zero-based sample at `[d,y,x,m]` is `1000*d + 100*y + 10*x + m + 0.25`. At X = 2 and Y = 1, the first mass bin gives **120.25, 1120.25 and 2120.25**. On slice 2, masses 2 and 3 Da are bins 1 and 2. The sum is **2121.25 + 2122.25 = 4243.5**. That sum covers only the selected pixel. Swap X and Y and the profile changes.

## Read the axes

Open the `peaks` dataset with `tofwerkReader`. Use `readSeries` for one varying axis or `readPlane` with horizontal and vertical axes in either of these pairs. Fix all other indices explicitly.

|Display axes|Fixed indices|Coordinates|
|---|---|---|
|`x`, `y`|`mass` and `depth`|Relative sample centers in µm. The first center is 0. Multiply `/FIBParams@ViewField` in mm by 1000 and divide by the scan width to get the step on both axes.|
|`mass`, `depth`|`x` and `y`|Nominal m/z centers from `/PeakData/PeakTable` in Da and zero-based sputter slices.|

`descriptor.metadata.tofwerk.lower` and `upper` give the stored integration limits in table order. [Spectral windows](/scientific/spectral-windows/) include centers on both bounds. Summing two stored peaks does not reintegrate raw events or calibrate the mass scale. Use the native numbers for measurement. A rendered map only shows contrast.

## Compare an acquisition

[NexusLIMS](https://github.com/datasophos/NexusLIMS/commit/ab2b4077aa2d6463d3f05afa22b4a321b9c5e039) describes two anonymized Tofwerk instrument files. The example ZIP contains only generated data. With a local copy of the opened instrument file, pass the column and row to the same program.

```sh
node peaks.ts 'pfib-tofwerk opened.h5' 4 7
```

The ten values are zero except for **0.25 on slice 2**. The sum at 2 and 3 Da on that slice is **2**. The 64 × 64 scan has 259 nominal masses and 0.15625 µm sampling. The X and Y positions are 0.625 and 1.09375 µm relative to the first sample. We compared the peaks with h5py and [RosettaSciIO](https://hyperspy.org/rosettasciio/supported_formats/tofwerk.html) 0.16.0 using `nominal_peak_data`. The raw file has no stored peak array. The reader refuses it.

## Bound the reads

This reader covers square scans with a 512-byte Tofwerk user block, fibTOF groups, a 76-byte nominal peak record and chunked little-endian float32 samples in `/PeakData/PeakData`. Each chunk spans one slice and one mass. The limits are 1,024 peaks, 16 MiB per decoded sample chunk and 64 MiB per selected plane or series. Smaller selections still decompress the chunks they touch. If a selected chunk is missing, the read stops with `UNSUPPORTED_OPERATION` and the chunk coordinates. A stored zero is valid. The reader does not reconstruct `EventList`, infer a physical sputter rate or align a microscope image.

On the instrument scan each mass plane occupies one 16 KiB decoded chunk. A 5 × 3 crop across six masses still needs six chunk decodes. With `hdf5ChunkCacheBytes: 98304`, the same request on the open document reused all six. A 48 KiB cache evicted them before reuse. The [decoded chunk cache](/scientific/hdf5/) is off by default. Close the document to release its entries.
