# Convert a Leica LIF stack to OME-Zarr

## Quick Answer

Open [one Leica stack](/scientific/ome-zarr-writing/?sample=leica#conversion-lab) and change Z to see different branches come into focus. Review the metadata changes, then choose **Report mode** to convert all four channels and seven planes. Local files stay in your browser.

## Try the example

1. Start at **ALEXA 488** (channel 1), Z plane 3. At Y=256, X=256–259 the raw samples are **85, 57, 98, 117**. Indices start at zero. Tap the image or use the arrow keys to move the ring. Home returns it to the center.
2. Change Z to 4. At the same position you should read **62, 71, 77, 41**. Return to plane 3. The square-root contrast and rounded µm labels affect only the display.
3. Open **Metadata decisions**. Strict mode declines the conversion. The standard output keeps channel order, labels, sample values and spatial calibration in meters. The sidecar `purejsimage.json` records the axis names, calibration evidence, component and channel annotations. The writer drops reader-specific metadata and uses white as the default channel color.
4. Choose **Report mode** to accept these changes. Keep the 256 × 256 tiles. Select **Pause after one chunk**, then **Resume conversion**. The writer checks the source and the saved chunk before continuing.
5. Expect **112 chunks verified**. The lab reopens the group, checks the axes and channel labels, then compares the **262,144 samples** in the selected plane. For a check of all 28 planes, see the [independent comparison](#project007-source).
6. Choose **Download ZIP**. Extract `dendrites.zarr.zip` with hidden files into an empty directory. Keep `README.txt` with the data for credit and `purejsimage.json` for the conversion report.

## Project007 source

© Peter Zentis, University of Cologne (2022). [Leica lif-file which does not open well with bioformats](https://doi.org/10.5281/zenodo.6606445). Zenodo, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

PureJsImage extracted **Cell 1 Dendrites zoom 1.5** into a [single-series LIF](/demo-data/scientific/leica/dendrites.lif.gzip) (1.53 MB gzip, 7.35 MB unpacked). This new container keeps the series description, dimensions, channel definitions and original samples. It omits project details, attachments, timestamps and other series. The stitched image discussed in the deposit is a different series.

To use the [original Project007.lif](https://zenodo.org/records/6606445/files/Project007.lif?download=1) (111.64 MB), choose **Open local LIF**, then select `MemBlock_2642`, channel 1 and Z plane 3. Both inputs produced the same C, Z, Y, X array. NumPy and Zarr Python independently compared all 7,340,032 samples with the original block. See [checksums, calibration and the extraction recipe](/demo-data/scientific/leica/SOURCES.md).

## Repeat the export in code

Use Node.js 26 in a new directory. Download the [Node.js example](/measurements/v1/export-stack.ts) and the gzip file above. Save the files as `export-stack.ts` and `dendrites.lif.gz`. The example uses the public writer at `purejsimage/scientific/writers/ome-zarr`.

```sh
npm install purejsimage@0.28.0
gzip -dc dendrites.lif.gz > dendrites.lif
node export-stack.ts plan lif dendrites.lif MemBlock_2642 --report
```

Review the decisions. Omit `--report` to see strict mode decline with exit code 2. When ready, write to a new directory. You can substitute `Project007.lif` for `dendrites.lif` in both commands.

```sh
node export-stack.ts create lif dendrites.lif MemBlock_2642 dendrites.zarr --report
node -e "console.log([...require('node:fs').readFileSync('dendrites.zarr/0/1/3/1/1').subarray(0,4)])"
```

Expect `[85, 57, 98, 117]`. The output shape is `[4, 7, 512, 512]` with uncompressed uint8 chunks of shape `[1, 1, 256, 256]`. Chunk `0/1/3/1/1` starts at Y=256, X=256. Include the source credit above when sharing the result.

See the [browser example](/measurements/v1/memory-zarr.ts) for a small in-memory export. The [writer guide](https://github.com/PureJsImage/PureJsImage/blob/v0.28.0/docs/ome-zarr-stack.md#write-from-an-open-dataset) covers `preflightOmeZarrStack(descriptor, options)`, `writeOmeZarrStack(dataset, sink, options)` and how to resume a directory export.

## Practice with a reversed Z axis

Choose [Practice data](/scientific/ome-zarr-writing/?sample=practice#conversion-lab) to use the [synthetic Leica sample](/measurements/v1/channels.lif). Its 36 float32 values make it easy to check every sample and the reversed Z order.

1. Select channel C and source Z plane 1 in dataset `Scan`. The last two pixels of the second row are **111.25 and 112.25 V**.
2. Open **Metadata decisions**. Strict mode declines this example because the standard fields cannot carry all its annotations. **Report mode** keeps calibration evidence and channel units in `purejsimage.json` and omits reader-specific metadata. Keep the LIF and review the sidecar before sharing.
3. Choose **Report mode**. Keep the default 2 × 3 tile. Select **Pause after one chunk** to interrupt the writer after a real write.
4. Select **Resume conversion**. The writer checks the selected stack and the existing output again. All six chunks should verify. The lab reopens the group and compares all 36 values.
5. Select **Download ZIP**. Extract the archive into an empty directory and include hidden files. The root contains `.zgroup`, `.zattrs`, `purejsimage.json` and the array directory `0`.

Output Z plane 0 corresponds to source plane 1 at −2 µm. Output plane 1 corresponds to source plane 0 at 2 µm. The writer reverses the samples to give the output a positive 4 µm step. X and Y start at 2 µm with steps of 0.5 and 1 µm.

## Reopen with Python

Run this from the directory containing the practice download `scan.zarr.zip`. The independent check uses NumPy and Zarr Python. It checks both the physical transform and the pixel values, including the channel order.

```sh
python -m pip install 'numpy==2.5.5' 'zarr==3.4.2'
```

```python
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import numpy as np
import zarr

with TemporaryDirectory() as folder:
    with ZipFile("scan.zarr.zip") as archive:
        archive.extractall(folder)
    group = zarr.open_group(Path(folder), mode="r")
    image = group["0"]
    assert image.shape == (3, 2, 2, 3)
    spec = group.attrs["multiscales"][0]
    assert [a["name"] for a in spec["axes"]] == ["c", "z", "y", "x"]
    scale, shift = spec["datasets"][0]["coordinateTransformations"]
    assert scale["scale"] == [1, 4, 1, 0.5]
    assert shift["translation"] == [0, -2, 2, 2]
    c, z, y, x = np.indices(image.shape)
    expected = np.array([-0.5, 0.125, 0.25])[c] + 100 * (1 - z) + 10 * y + x
    np.testing.assert_array_equal(image[:], expected.astype("float32"))
    print(image[2, 0, 1, 1:])
```

Expect `[111.25 112.25]`. These constants describe the example only. For your own file compare the source coordinates and samples at the corresponding positions.

## Supported stacks

The [OME-Zarr viewer](/ome-zarr/) reads a wider range of inputs. The opt-in writer produces one NGFF 0.4 image on Zarr v2, in channel, Z, Y, X order. It writes uncompressed C-order tiles with X varying fastest.

| Field | Conversion rule |
| --- | --- |
| Samples | One scalar or intensity per position. The writer accepts uint8, uint16, int16 and float32. Multibyte values use big-endian storage. |
| Channels | 2 to 1,024 channels. Keep order, labels and 24-bit RGB colors. Missing labels use the index. Missing colors default to white. Report mode records out-of-range colors in the sidecar and displays white. |
| Geometry | One regular calibrated X, Y, Z grid in nm, µm, mm, cm, m or Å. X and Y increase. Z may decrease. Strict mode refuses a reversal that changes a position through rounding. Report mode shows the largest difference. |
| Missing values | Native samples stay unchanged. A supplied missing-value marker goes in the sidecar. Padding uses zero and carries no mask information. |
| Unsupported inputs | Extra axes such as time, irregular or uncalibrated grids, label images, pyramids and separate spatial references. Report mode cannot override these refusals. |

## Cost and recovery

The lab previews a full uint8 plane when each edge has 8–512 samples. Other previews show up to 240 × 160 pixels from the upper left. Channel and plane choices affect the preview. Conversion includes the whole selected dataset. A new conversion reads the selected samples twice, then checks every stored chunk. Changing the practice tile width to 2 gives 12 chunks with 48 bytes of edge padding. The completed byte count includes Zarr metadata. For larger stacks the extra comparison after reopening covers the selected preview.

ZIP output allows 12 MiB of padded chunks in a 16 MiB memory destination. The download needs additional memory. Where a directory picker is available, choose an empty folder for up to 512 MiB of chunks. Keep exclusive access. The lab allows 4,090 chunks with tile edges from 1 to 1,024 samples. Increase the tile size if the chunk count is too high.

Only this tab can resume its checkpoint. Reloading loses the checkpoint. A changed stack, calibration or plan stops the resume. A folder export can leave partial files if interrupted. Use a new, empty folder to restart.
