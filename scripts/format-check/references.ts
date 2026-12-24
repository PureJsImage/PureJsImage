// The files are identified by their complete contents. See docs/architecture/format-check.md.
// Some programs omit the writer, or keep the name of an earlier program in the file.
export const writers = new Map([
  ['66130ae38cafbed25e917d1cdcf4dd314ef7ddbcdde948f058b4de46fb911495', 'Adobe Illustrator'],
  ['8b6a2b646921f332c20ca194ecf57e3843f8f9d86eb75fae160005cf15febea4', 'GIMP'],
  ['1c2af309421609b5d244afeb8345a0cd4e7f39ca0eaf6c3c3bde87f48ae273ec', 'ImageMagick'],
  ['721ec7ab7035389c21a5fc15a1a12ec247083faf446a54e8808c8d78b117f72f', 'GIMP'],
  ['b38da174209d9e0b23417b00c23af6189b4f4ee9f8c10351714bc96c333a38cc', 'ImageMagick'],
  ['9ebb1f35b5217e75d20beb3e8c25aacf7fdf6d39c5b9835bd2adf26c8d2cc7a9', 'imagecodecs'],
  ['c52a5cf365a36b7c0b0153e8c1f8e3fe15d663b6449694016de547e691cec26b', 'Python tile writer'],
])

// OpenEXRCore 3.1. Decode each scan line chunk to HALF at native sampling,
// promote to big-endian FLOAT in row order, then take SHA-256.
export const sampled = new Map<string, Record<string, string>>([
  [
    'd1016a9177e723122f982fe79077dd71d42bf2b4da565d35f4c728f8a5688236',
    {
      BY: '2df456460c61309a1404fca4531243824ffa889c59836bb2813175d0b83ddbab',
      RY: '979e6b62c12e142b3089dd0ad43f3cc7caafe7dcba3d1fc84fdf728f224eb6bb',
      Y: '9f52f5ba008e721b9e6987cffecfa932fe88fef2362db76b8f0ff8d4bd176685',
    },
  ],
  [
    '7d0b9b7e6f19a698ff733539de15760a07f6771a1a4f5c1e545ac03d7a4ce293',
    {
      BY: '250604c3e71929518e605867d4433751f9ef329a99e15395f4ac34e5936ecd31',
      RY: '3f78120b27e193b583a20b811d2d8d88eb434383ea66365fda4ef47947e06ec7',
      Y: '0cbad1a523edfd88a1c04e4848df2b0156e7c1edacc1e01195a8c0b312734731',
    },
  ],
])

// OpenJPEG 2.5.4 opj_decode before color conversion. Repeat each chroma value
// over its 2 by 2 cell and interleave Y, Cb and Cr.
export const yuv = {
  file: 'cbf696d96ec5fb4820965eebf923bdeb9de5720ab8a60dd5c40c8a651e5f9d79',
  pixels: 'dd7dbf87a3fec9b8b789446cbc0fe78d1c9d4874bc0c7ac778a74dcbee16f424',
}
