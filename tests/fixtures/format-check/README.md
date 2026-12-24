# Writer samples for the format check

[ordinary_normal.psd](https://github.com/psd-tools/psd-tools/blob/9ca55aa09f35504ff93eed0057ae882accedd8bb/tests/psd_files/clipping-alpha/ordinary_normal.psd)
comes from Kota Yamaguchi and the psd-tools contributors. See [their MIT license](LICENSE-psd-tools).
Its version resource names psd-tools 1.26.0. SHA-256 is
`8088bf72f96ec5e727ae442c83b870440faba8d23aa964af1b4edbf5ce2b3b37`.

The other eight files are original test patterns under this project's MIT license.
These commands make the input gradient and three files with ImageMagick 7.1.2-18 and FFmpeg.

```sh
magick -size 31x29 gradient:red-blue -depth 8 -compress Zip im.psd
magick -size 35x31 gradient:gold-teal -strip -depth 8 sample.png
magick sample.png -compress Piz im.exr
ffmpeg -i sample.png -vf setsar=1 -threads 1 -pix_fmt gbrpf32le ffmpeg.exr
```

- GIMP 3.2.8 exported the same PNG to PSD and EXR with default settings.
- imagecodecs 2026.11.11 wrote `uint.exr` with ZIP. Its RGBA array has 32 columns and
  24 rows. Unsigned sample i is 1234567 times i, starting at zero.
- OpenEXR 3.1 wrote `tiled.exr` with ImfOpenTiledOutputFile. It has four 16 by 16
  tiles in one level. RGBA sample i is i divided by 1024 in half precision.
- A Python script wrote `tiles.jhc` with six tiles in reverse order. The gray value
  at x,y is `1 + (3*x + 7*y + floor(x*y/11)) % 255`. The script encoded each 32 by 32
  tile with imagecodecs and OpenJPH 0.33.0 at one resolution. It took only the packet
  after SOD, wrote a new 96 by 64 codestream with LRCP order and two quality layers,
  and added an empty second packet in each tile. OpenJPEG decoded all 6,144 original
  samples exactly. This checks a fifth file writer with a different tile layout.
  Four distinct encoders supplied compressed blocks.

[The reference list](../../../scripts/format-check/references.ts) records writers by
SHA-256 when a file lacks the name or names the packet encoder.
