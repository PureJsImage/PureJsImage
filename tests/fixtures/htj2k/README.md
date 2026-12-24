# HTJ2K test pictures

I made these pictures from integer sequences for this repository. They use
the repository's MIT license. No external images are included.

To reproduce them, pass the arrays below to imagecodecs htj2k_encode
with OpenJPH 0.33.0. Indices start at zero. The arrays are in row order.

- tiny is 2 by 2, unsigned bytes 1 through 4, with two resolutions.
- signed is 31 by 32, signed shorts with value (121i mod 4096) - 2048.
  Set bitspersample to 12.
- tiles and lossy are 37 by 35 RGB with three resolutions. Byte i is
  (17i + 53 floor(i / 111) + floor(i² / 173)) mod 256. For tiles use
  24 by 24 tiles and tlm=True. For lossy use level=0.02.
- gray-lossy is 16 by 16, bytes 0 through 255, three resolutions and
  level=0.02.

The raw files are the bytes returned by imagecodecs jpeg2k_decode
with OpenJPEG 2.5.4. The lossless pictures gave the original arrays.

For yuv.jph I combined three one-resolution grayscale packets in a JPH
file with the unknown color flag set. Y is [10,40,201,255,23,50,160,40]
in two rows. Cb is [128,129] and Cr is [129,125]. Both have sampling
factors of two on each axis. OpenJPEG 2.5.4 supplied the expected RGB.

For offset.jhc the image and tile start at (1, 1). OpenJPEG and OpenJPH
both decode the reduced level to 25, 32, 52 and 59 in row order.
Run this from the repository root to make it again.

```python
import numpy as np
import imagecodecs as ic

pixels = np.arange(16, dtype='u1').reshape(4, 4) * 3 + 25
data = bytearray(ic.htj2k_encode(pixels, resolutions=2))
for offset in [8, 12, 16, 20, 32, 36]:
    data[offset + 3] += 1
with open('tests/fixtures/htj2k/offset.jhc', 'wb') as stream:
    stream.write(data)
```

## Classic JPEG 2000 packets

These two files exercise the same packet reader. I generated both under MIT.
For layers.j2k, save a 48 by 48 Pillow L image with OpenJPEG 2.5.4.
Pixel i is (17i + floor(i² / 7)) mod 256. Use num_resolutions=2,
codeblock_size=(4, 4), precinct_size=(16, 16), quality_layers=[32, 12, 3, 1]
and plt=True. OpenJPEG reads the original bytes.

For empty.j2k, FFmpeg writes seven empty packets with SOP and EPH.
OpenJPEG reads gray 128 everywhere.

```sh
ffmpeg -f lavfi -i color=gray:size=128x128 -frames:v 1 -pix_fmt gray -c:v jpeg2000 -threads 1 -pred 1 -format j2k -sop 1 -eph 1 empty.j2k
```
