// Generated from capabilities/manifest.json and package.json.
// Run npm run scientific:reader-catalog:generate. Do not edit directly.

import type { ReaderIndexEntry } from './browser-reader-index.ts'

export const photoReaders: readonly ReaderIndexEntry[] = [
  {
    "id": "purejsimage/png",
    "version": "1.0.0",
    "extensions": [
      "png"
    ],
    "mediaTypes": [
      "image/png"
    ]
  },
  {
    "id": "purejsimage/jpeg",
    "version": "1.1.0",
    "extensions": [
      "jpg",
      "jpeg",
      "jpe"
    ],
    "mediaTypes": [
      "image/jpeg"
    ]
  },
  {
    "id": "purejsimage/webp",
    "version": "1.0.0",
    "extensions": [
      "webp"
    ],
    "mediaTypes": [
      "image/webp"
    ]
  },
  {
    "id": "purejsimage/bmp",
    "version": "1.0.0",
    "extensions": [
      "bmp",
      "dib"
    ],
    "mediaTypes": [
      "image/bmp",
      "image/x-ms-bmp"
    ]
  },
  {
    "id": "purejsimage/flir",
    "version": "1.1.0",
    "extensions": [
      "jpg",
      "jpeg"
    ],
    "mediaTypes": [
      "image/jpeg"
    ]
  },
  {
    "id": "purejsimage/mirax",
    "version": "1.1.0",
    "extensions": [
      "mrxs"
    ],
    "mediaTypes": [
      "application/x-mirax"
    ]
  }
]

export const readerSignatures: readonly [number, number[], string[]][] = [
  [0,[118,47,49,1],["purejsimage/exr"]],
  [0,[147,78,85,77,80,89],["purejsimage/npy"]],
  [0,[137,80,78,71,13,10,26,10],["purejsimage/png"]],
  [0,[255,216,255],["purejsimage/jpeg","purejsimage/flir","purejsimage/mirax"]],
  [0,[0,0,0,12,106,80,32,32],["purejsimage/jp2"]],
  [8,[87,69,66,80],["purejsimage/webp"]],
  [0,[66,77],["purejsimage/bmp"]],
  [0,[90,73,83,82,65,87,70,73,76,69],["purejsimage/czi"]],
  [0,[37,32],["purejsimage/evt3"]],
  [0,[65,82,50,86,48,48,48,54],["purejsimage/nexrad-level2"]],
  [0,[70,79,82,77,65,84,32,58],["purejsimage/sfrm"]],
  [0,[79,98,106,101,99,116,32,61,32,73,115,105,115,67,117,98,101],["purejsimage/isis3"]],
  [0,[136,27,3,111],["purejsimage/metropro"]],
  [0,[71,82,73,66],["purejsimage/grib1","purejsimage/grib2"]],
  [0,[67,68,70],["purejsimage/minc1"]],
  [0,[86,67,65,32,68,65,84,65],["purejsimage/opdx"]],
  [0,[80,68,83,95,86,69,82,83,73,79,78,95,73,68],["purejsimage/pds3"]],
  [0,[79,68,76,95,86,69,82,83,73,79,78,95,73,68],["purejsimage/pds3"]],
  [0,[79,76,89,77,80,85,83,82,65,87,70,79,82,77,65,84],["purejsimage/oir"]],
  [0,[87,68,70,49],["purejsimage/wdf"]],
  [0,[65,110,100,111,114,32,84,101,99,104,110,111,108,111,103,121,32,77,117,108,116,105,45,67,104,97,110,110,101,108,32,70,105,108,101],["purejsimage/sif"]],
  [0,[77,65,84,76,65,66,32,53,46,48,32,77,65,84,45,102,105,108,101],["purejsimage/mat5"]],
  [0,[80,81,84,84,84,82,0,0],["purejsimage/ptu"]],
  [0,[0,0,0,1],["purejsimage/mgh"]],
  [0,[73,73,151,1],["purejsimage/tia-ser"]],
  [0,[74,75,0,2,0,0,0,0],["purejsimage/tia-emi"]],
  [1992,[0,0,64,64],["purejsimage/spe"]],
  [0,[71,114,105,100,32,100,105,109,61],["purejsimage/nanonis-3ds"]],
  [42,[42,73,68,69,78,84,73,70,73,67,65,84,73,79,78],["purejsimage/sdt"]],
  [0,[65,65,77,86,72,70,83,83],["purejsimage/bcf"]],
  [0,[77,65,80,83,80,69,67,84,82,65,95,68,65,84,65],["purejsimage/edax"]],
  [0,[246,40,28,63],["purejsimage/edax"]],
  [0,[51,51,51,63],["purejsimage/edax"]],
  [2,[3,0,2,0],["purejsimage/mla-xpoints"]],
  [16,[78,68,50,32,70,73,76,69,32,83,73,71,78,65,84,85,82,69,32,67,72,85,78,75,32,78,65,77,69,48,49,33],["purejsimage/nd2"]],
  [13,[60,0,76,0,77,0,83,0,68,0,97,0],["purejsimage/lif"]],
  [0,[76,66,76,83,73,90,69,61],["purejsimage/vicar"]],
  [0,[58,45,41],["purejsimage/dsn6"]],
  [64,[109,97,114,32,114,101,115,101,97,114,99,104],["purejsimage/mar345"]],
  [128,[109,97,114,32,114,101,115,101,97,114,99,104],["purejsimage/mar345"]],
  [0,[91,68,97,116,97,83,101,116,93],["purejsimage/nid"]],
  [0,[71,87,89,80],["purejsimage/gwy"]],
  [0,[92,42,70,105,108,101,32,108,105,115,116],["purejsimage/nanoscope"]],
  [0,[71,119,121,100,100,105,111,110,32,83,105,109,112,108,101,32,70,105,101,108,100,32,49,46,48],["purejsimage/gsf"]],
  [0,[58,78,65,78,79,78,73,83,95,86,69,82,83,73,79,78,58],["purejsimage/nanonis-sxm"]],
  [0,[68,73,71,73,84,65,76,32,83,85,82,70],["purejsimage/digital-surf"]],
  [0,[68,83,67,79,77,80,82,69,83,83,69,68],["purejsimage/digital-surf"]],
  [0,[73,77,71,66,76,79],["purejsimage/blockfile"]],
  [0,[65,68,69,80,84],["purejsimage/ge-detector"]],
  [0,[92,36,70,70,70,95,83,84,65,82,84,58],["purejsimage/fit2d"]],
  [0,[77,0,0,0,65,0,0,0,83,0,0,0,75,0,0,0],["purejsimage/fit2d-mask"]],
  [0,[65,108,105,99,111,110,97,73,109,97,103,105,110,103],["purejsimage/al3d"]],
  [0,[102,0,105,0,108,0,101,0,102,0,111,0,114,0,109,0,97,0,116,0],["purejsimage/bcrf"]],
  [0,[70,82,84,77,95,71,76,73,68,69,82,86,49,46,48,48],["purejsimage/frt"]],
  [0,[1,176,147,255],["purejsimage/mdt"]],
  [0,[1,0,68,105,114,101,99,116,111,114,121],["purejsimage/opd"]],
  [0,[102,105,108,101,84,121,112,101,32,32,32,32,32,32,73,109,97,103,101],["purejsimage/mi"]],
  [0,[86,75,51,95],["purejsimage/vk"]],
  [0,[86,75,52,95],["purejsimage/vk"]],
  [0,[86,75,54],["purejsimage/vk"]],
  [0,[97,73,83,79,45,49,46,48],["purejsimage/sdf"]],
  [0,[98,73,83,79,45,49,46,48],["purejsimage/sdf"]],
  [0,[77,81,49,44],["purejsimage/mib"]],
  [0,[88,73,83,70,48,49,48,48],["purejsimage/xisf"]],
  [0,[35,65,83,68,70,32],["purejsimage/asdf"]],
  [0,[83,73,77,80,76,69,32,32,61],["purejsimage/fits"]],
  [0,[78,82,82,68,48,48,48],["purejsimage/nrrd"]],
  [128,[68,73,67,77],["purejsimage/dicom"]],
  [208,[77,65,80,32],["purejsimage/mrc"]],
  [344,[110,43,49],["purejsimage/nifti"]],
  [4,[110,43,50],["purejsimage/nifti"]],
  [0,[31,139,8],["purejsimage/nifti","purejsimage/fits","purejsimage/mgh"]],
  [0,[80,75,3,4],["purejsimage/npz","purejsimage/x3p","purejsimage/ome-zarr","purejsimage/zspy","purejsimage/velox-emd","purejsimage/panta-rhei","purejsimage/plux"]],
  [0,[73,73,42,0],["purejsimage/dng","purejsimage/lext","purejsimage/eer","purejsimage/ventana","purejsimage/jpk","purejsimage/micro-manager","purejsimage/philips-tiff","purejsimage/scanimage","purejsimage/lsm","purejsimage/scn","purejsimage/tiff","purejsimage/ome-tiff","purejsimage/aperio-svs","purejsimage/ndpi"]],
  [0,[77,77,0,42],["purejsimage/dng","purejsimage/lext","purejsimage/eer","purejsimage/ventana","purejsimage/jpk","purejsimage/micro-manager","purejsimage/philips-tiff","purejsimage/scanimage","purejsimage/lsm","purejsimage/scn","purejsimage/tiff","purejsimage/ome-tiff","purejsimage/aperio-svs","purejsimage/ndpi"]],
  [0,[73,73,43,0],["purejsimage/dng","purejsimage/lext","purejsimage/eer","purejsimage/ventana","purejsimage/jpk","purejsimage/micro-manager","purejsimage/philips-tiff","purejsimage/scanimage","purejsimage/lsm","purejsimage/scn","purejsimage/tiff","purejsimage/ome-tiff","purejsimage/aperio-svs","purejsimage/ndpi"]],
  [0,[77,77,0,43],["purejsimage/dng","purejsimage/lext","purejsimage/eer","purejsimage/ventana","purejsimage/jpk","purejsimage/micro-manager","purejsimage/philips-tiff","purejsimage/scanimage","purejsimage/lsm","purejsimage/scn","purejsimage/tiff","purejsimage/ome-tiff","purejsimage/aperio-svs","purejsimage/ndpi"]],
  [0,[137,72,68,70,13,10,26,10],["purejsimage/arina","purejsimage/datx","purejsimage/minc2","purejsimage/odim-h5","purejsimage/h5oina","purejsimage/eiger","purejsimage/hdf5","purejsimage/bdv","purejsimage/ncem-emd","purejsimage/velox-emd","purejsimage/ims","purejsimage/netcdf4","purejsimage/nexus","purejsimage/hspy","purejsimage/delmic","purejsimage/mat"]],
  [512,[137,72,68,70,13,10,26,10],["purejsimage/arina","purejsimage/datx","purejsimage/minc2","purejsimage/odim-h5","purejsimage/h5oina","purejsimage/eiger","purejsimage/hdf5","purejsimage/bdv","purejsimage/ncem-emd","purejsimage/velox-emd","purejsimage/ims","purejsimage/netcdf4","purejsimage/nexus","purejsimage/hspy","purejsimage/delmic","purejsimage/mat","purejsimage/tofwerk"]],
  [1024,[137,72,68,70,13,10,26,10],["purejsimage/arina","purejsimage/datx","purejsimage/minc2","purejsimage/odim-h5","purejsimage/h5oina","purejsimage/eiger","purejsimage/hdf5","purejsimage/bdv","purejsimage/ncem-emd","purejsimage/velox-emd","purejsimage/ims","purejsimage/netcdf4","purejsimage/nexus","purejsimage/hspy","purejsimage/delmic","purejsimage/mat"]],
  [96,[160,192],["purejsimage/dv"]],
  [96,[192,160],["purejsimage/dv"]],
]
