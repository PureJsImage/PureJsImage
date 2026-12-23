<!-- Generated from capabilities/manifest.json by npm run capabilities:generate. Do not edit directly. -->
# PSD and PSB codec support

PureJsImage reads the merged picture and the layers of Photoshop files. The codec is experimental and
read only. Import it from `purejsimage/codecs/psd`. It is not part of `allCodecs`. `inspect`, `convert`,
`preview` and `openImage` load it when they meet a PSD. The [PSD guide](../psd.md) has examples.

## Merged picture

- [x] PSD (version 1) and PSB (version 2)
- [x] Bitmap, gray, indexed, RGB, CMYK and Lab
- [x] Duotone as its gray picture, with a message that the inks are not applied
- [x] Each channel of a multichannel file as a gray picture
- [x] 1, 8, 16 and 32 bits for each sample, with 32-bit light changed to sRGB
- [x] Raw, PackBits, ZIP and ZIP with prediction
- [x] Transparency of the picture, told apart from saved selections
- [x] White removed from partly transparent Photoshop pixels. For other writers the reader estimates whether white was mixed in
- [x] ICC profile, resolution, EXIF and XMP
- [x] A message in place of the blank picture of a file saved without "Maximize Compatibility"
- [x] Region decode in bands of rows
- [ ] Colors of duotone inks and spot colors
- [ ] Values above white in 32-bit files for display output
- [x] ZIP data with a separate stream for each channel, as ImageMagick writes it

## Layers

- [x] Name in Unicode, place, size, opacity, fill opacity, blend mode, visibility and groups
- [x] Kind: pixels, text, shape, fill, adjustment, smart object or group
- [x] The words of text layers and the names of effects
- [x] Each layer with pixels as its own picture with transparency
- [x] Drawn masks and paths, with their density
- [x] The small preview of a file without a merged picture
- [ ] Blending of layers into one picture
- [ ] Layer effects, adjustments, clipping and soft mask edges
- [ ] Files inside of smart objects

## Encode

- [ ] PSD and PSB output

## Validation

- [x] Section lengths, layer counts, channel lengths, places and packed rows are checked before use
- [x] 512 damaged files in the normal tests end in a picture or an `ImageError`
- [x] Files from Photoshop, Illustrator and GIMP compared with ImageMagick
- [x] Layers put together by a test compared with the picture that Photoshop stored
- [x] Lab colors compared with LittleCMS
