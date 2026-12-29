/// <reference types="vite/client" />
// Reuse the URL from guides/image-memory.astro. Fetch only the chosen example.
import geyser from '../../../../benchmark/agent-tasks/inputs/geyser.jpg?url'

type Size = readonly [width: number, height: number]
interface Facts {
  format: 'jpeg' | 'heif' | 'png' | 'webp' | 'bmp' | 'tiff' | 'psd' | 'dng'
  stored: Size
  upright: Size
  /** Effective orientation, including HEIF rotation. Absent tags mean 1. */
  orientation: 1 | 6
  frames: number
  pages: number
  /** Roles of the pictures. Repeated frames and pages are counted above. */
  pictures: readonly string[]
  profile: 'sRGB' | 'Display P3' | 'Adobe RGB' | null
  position: boolean
  bitDepth: number
}
export interface UploadExample {
  id: string
  title: string
  special: string
  risk: string
  remedy: string
  url: string
  /** Pass this name and type to File, even when they disagree with the bytes. */
  name: string
  type: string
  bytes: number
  sha256: string
  sender: string
  mistake: string
  check: string
  credit: string
  source: string
  licence: string
  changes: string
  facts: Facts
}

function picture(
  format: Facts['format'],
  width: number,
  height: number,
  options: Partial<Omit<Facts, 'format' | 'stored' | 'upright'>> = {},
): Facts {
  return {
    format,
    stored: [width, height],
    upright: options.orientation === 6 ? [height, width] : [width, height],
    orientation: 1,
    frames: 1,
    pages: 1,
    pictures: ['main'],
    profile: null,
    position: false,
    bitDepth: 8,
    ...options,
  }
}

const project = {
  credit: 'PureJsImage',
  source: 'https://purejsimage.com/demo-data/app/SOURCES.md',
  licence: 'MIT',
}
const usgs = {
  credit: 'USGS Communications and Publishing, Old Faithful',
  source: 'https://commons.wikimedia.org/wiki/File:Old_Faithful_(121394).jpg',
  licence: 'US public domain',
}
const attribution = 'CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)'
const galaxy = {
  credit: 'NASA, ESA, S. Beckwith (STScI) and the Hubble Heritage Team (STScI/AURA)',
  source: 'https://archive.stsci.edu/prepds/m51/',
  licence: attribution,
}
const nebula = {
  credit: 'Jeff Hester and Paul Scowen (Arizona State University) and NASA/ESA',
  source: 'https://esahubble.org/projects/fits_liberator/eagledata/',
  licence: attribution,
}

export const uploadExamples: readonly UploadExample[] = [
  {
    id: 'sideways',
    risk: 'Removing the rotation tag leaves the photo sideways.',
    remedy: 'Use convertMany to turn the pixels before removing tags.',
    special: 'Saved on its side',
    title: 'Sideways photo',
    url: '/demo-data/upload/sideways.jpg',
    name: 'sideways.jpg',
    type: 'image/jpeg',
    bytes: 35490,
    sha256: '0db7669bc449f367d5a6c2008cb62064da52d57a0973d7be77af4a411d9010c7',
    sender: 'A traveler sends a photo with a turn recorded in EXIF.',
    mistake: 'Stripping EXIF before turning the pixels leaves the geyser on its side.',
    check:
      'Without orientation 6 the pixels measure 400 × 600. Turning them clockwise gives 600 × 400.',
    ...usgs,
    changes: 'We cropped the large site photo, turned it left and added orientation 6.',
    facts: picture('jpeg', 400, 600, { orientation: 6 }),
  },
  {
    id: 'adobe',
    risk: 'Ignoring the profile dulls the map.',
    remedy: "Use color: 'srgb' to convert Adobe RGB.",
    special: 'A color profile for print',
    title: 'Adobe RGB map',
    url: '/demo-data/upload/adobe.jpg',
    name: 'adobe.jpg',
    type: 'image/jpeg',
    bytes: 51376,
    sha256: 'c4683645fd0514756e63e19f4ac6661cd8aa039c8b7a8518c5859e466a5edf6f',
    sender: 'A cartographer exports a map for print in Adobe RGB.',
    mistake: 'Treating the map as sRGB changes its colors.',
    check:
      'With the profile ignored, at least one channel changes by over 50 levels on a scale of 0 to 255.',
    ...project,
    changes: 'We resized the Gull Island map and assigned our Adobe RGB matrix profile.',
    facts: picture('jpeg', 640, 441, { profile: 'Adobe RGB' }),
  },
  {
    id: 'hdr',
    risk: 'A flat copy loses the brightness map.',
    remedy: 'Check source.color.hdr and keep the original for HDR screens.',
    special: 'A second picture restores highlights',
    title: 'HDR photo',
    url: '/demo-data/upload/pixel.jpg',
    name: 'pixel.jpg',
    type: 'image/jpeg',
    bytes: 43149,
    sha256: '559ed0aa5897bb8e9a4a2807507da93b141aa5cf604e16db06ba92ad79c8719c',
    sender: 'A Pixel owner sends a photo of the sun behind clouds.',
    mistake: 'Saving the first JPEG alone loses the gain map that restores bright highlights.',
    check: 'The gain map starts at byte 40,916. The JPEG before it has no gain map on its own.',
    credit:
      'Mishaal Rahman, Ultra HDR Samples, original 05. Pixel 6 Pro, Android 14 QPR1 Beta 2, Google Camera v9.1.098',
    source: 'https://github.com/MishaalRahmanGH/Ultra_HDR_Samples',
    licence: attribution,
    changes:
      'We resized and encoded both pictures again, rebuilt the HDR tags and removed the original EXIF.',
    facts: picture('jpeg', 510, 384, { profile: 'sRGB', pictures: ['main', 'gain map'] }),
  },
  {
    id: 'logo',
    risk: 'Clear corners turn black.',
    remedy: "Use format: 'webp' without a background.",
    special: 'Clear corners around the icon',
    title: 'Transparent logo',
    url: '/assets/brand/purejsimage-brand-mark-512.png',
    name: 'purejsimage-brand-mark-512.png',
    type: 'image/png',
    bytes: 18862,
    sha256: 'def594496c60f48cd843cfcf656691f901d38453413af76188af78590b55bb7a',
    sender: 'A site owner uploads a logo for a colored header.',
    mistake: 'Saving as JPEG makes the clear edges opaque.',
    check:
      'After a canvas JPEG export at quality 0.8 in Chrome 159, 11,204 pixels changed opacity.',
    ...project,
    source: 'https://purejsimage.com/brand/',
    licence: 'PureJsImage project (MIT). No separate brand licence is listed.',
    changes: 'We reuse the 512 pixel brand mark unchanged.',
    facts: picture('png', 512, 512),
  },
  {
    id: 'motion',
    risk: 'Reading the JPEG misses the film.',
    remedy: 'Check source.parts for motion and keep the original.',
    special: 'Three seconds of film after the still',
    title: 'Motion photo',
    url: '/demo-data/upload/motion.jpg',
    name: 'motion.jpg',
    type: 'image/jpeg',
    bytes: 87011,
    sha256: '8ebd5ab8f3d72254de5acc6b34a83f9ede30a9d455d5a9472acc134ac276937e',
    sender: 'A camera app sends a still with a short movie attached.',
    mistake: 'Stopping at the JPEG end marker cuts off the whole movie.',
    check: 'The XMP offset points to a 41,196-byte MP4 after the JPEG. It contains 30 frames.',
    ...project,
    changes:
      'We filmed the ferry crossing our harbor illustration for three seconds and attached the film to the middle frame.',
    facts: picture('jpeg', 640, 400, { pictures: ['main', 'movie'] }),
  },
  {
    id: 'print',
    risk: 'Losing the Adobe marker changes how readers interpret the inks.',
    remedy: "Use color: 'srgb' and check the print colors.",
    special: 'Four ink channels',
    title: 'CMYK print file',
    url: '/demo-data/upload/print.jpg',
    name: 'print.jpg',
    type: 'image/jpeg',
    bytes: 89766,
    sha256: '9e98a8cc64cbe04148ef2c36d10d7e72d4785babe79826cf8d5dcd416b03ff54',
    sender: 'A print shop sends a four-channel JPEG proof.',
    mistake: 'Rejecting every JPEG with more than three components rejects this readable proof.',
    check:
      'The JPEG has four components encoded as YCCK. Converting it to RGB produces a 696 × 472 picture.',
    ...galaxy,
    changes: 'We converted the Hubble color view to CMYK and left out the profile.',
    facts: picture('jpeg', 696, 472),
  },
  {
    id: 'position',
    risk: 'Renaming the photo keeps the position.',
    remedy: "Use metadata: 'none' to remove GPS tags.",
    special: 'Invented coordinates at 0°, 0°',
    title: 'Photo with GPS',
    url: '/demo-data/upload/position.jpg',
    name: 'position.jpg',
    type: 'image/jpeg',
    bytes: 24614,
    sha256: '308a31cb73502675b29be2f0cae1925a9224405f7401441f76e8db3fbde654f6',
    sender: 'A hiker shares a photo with location tags enabled.',
    mistake: 'Renaming the file leaves both coordinates in EXIF.',
    check: 'The renamed file still contains three zero fractions for each coordinate.',
    ...usgs,
    changes:
      'We cropped the site preview and added a fictional camera, date and position at 0°, 0°.',
    facts: picture('jpeg', 660, 300, { position: true }),
  },
  {
    id: 'heic',
    risk: 'Some browsers cannot open the picture.',
    remedy: 'Choose the experimental HEIC reader or ask for JPEG.',
    special: 'A rotated photo and a small copy',
    title: 'HEIC with thumbnail',
    url: '/demo-data/upload/galaxy.heic',
    name: 'galaxy.heic',
    type: 'image/heic',
    bytes: 25999,
    sha256: 'beae9eddbfafa5f1678e45307ea01096d6e534517296965e5d7439d9077fab1d',
    sender: 'A phone user shares a HEIC file with a small preview.',
    mistake: 'Reading the first stored size ignores the turn and misses a second picture.',
    check:
      'The experimental reader finds two sizes, 400 × 600 and 80 × 120. Both have orientation 6.',
    ...galaxy,
    changes:
      'We made this HEIC from the Hubble color image with two HEVC stills, rotation and EXIF. It did not come from a phone.',
    facts: picture('heif', 400, 600, { orientation: 6, pictures: ['main', 'thumbnail'] }),
  },
  {
    id: 'screen',
    risk: 'JPEG can blur small letters.',
    remedy: "Try format: 'webp' and compare the small text.",
    special: 'Small text and sharp edges',
    title: 'API screenshot',
    url: '/demo-data/app/screenshot.png',
    name: 'screenshot.png',
    type: 'image/png',
    bytes: 379460,
    sha256: '8cd5b62ee82fbbe994c5cef8352e5ad4214d708bc83544cbbe4173bb5d29dc1a',
    sender: 'A developer attaches a screenshot to a support request.',
    mistake: 'Saving the text and diagrams as a lossy JPEG changes their pixels.',
    check:
      'A canvas JPEG round trip at quality 0.8 in Chrome 159 changed RGB values in 770,721 pixels.',
    ...project,
    source: 'https://purejsimage.com/docs/api/resize/',
    licence: 'PureJsImage project (MIT). No separate screenshot licence is listed.',
    changes: 'We reuse the playground screenshot unchanged.',
    facts: picture('png', 2400, 1510),
  },
  {
    id: 'sunrise',
    risk: 'Eight bits round close shades together.',
    remedy: "Use format: 'png' to keep 16 bits for editing.",
    special: 'Fine steps in the sky',
    title: '16-bit sunrise',
    url: '/demo-data/upload/sunrise.png',
    name: 'sunrise.png',
    type: 'image/png',
    bytes: 6632,
    sha256: 'ef75222a0b90b1dd0b31ce7f5df55a04ddf46a17653a53b79e627fa387da4bd2',
    sender: 'An artist sends a smooth gradient from a drawing app.',
    mistake: 'An eight-bit preview merges distinct shades of the sky.',
    check:
      'The first two rows have blue values of 26,624 and 26,669. Both become 104 in eight bits.',
    ...project,
    source: 'https://github.com/PureJsImage/PureJsImage/blob/main/scripts/make-upload-examples.ts',
    changes: 'We drew the hills and sky directly in 16-bit RGB.',
    facts: picture('png', 640, 400, { bitDepth: 16 }),
  },
  {
    id: 'fax',
    risk: 'A single copy misses page two.',
    remedy: 'Use frame: 1 for page two.',
    special: 'Return times on page two',
    title: 'Two-page fax',
    url: '/demo-data/upload/ferry.tiff',
    name: 'ferry.tiff',
    type: 'image/tiff',
    bytes: 5958,
    sha256: '4c63958cfc63464bcd12701a202903337a68ffbec38fe94a19668ef83be33f27',
    sender: 'A ferry operator scans the timetable as one fax file.',
    mistake: 'Showing only page one hides every return crossing.',
    check:
      'The TIFF has two Group 4 pages. A single PNG conversion reports that it left out page two.',
    ...project,
    source: 'https://github.com/PureJsImage/PureJsImage/blob/main/scripts/make-upload-examples.ts',
    changes: 'We wrote an imaginary timetable and rendered both pages in black and white.',
    facts: picture('tiff', 680, 880, { bitDepth: 1, pages: 2, pictures: ['page'] }),
  },
  {
    id: 'p3',
    risk: 'Colors change when the profile is ignored.',
    remedy: "Use color: 'srgb' to convert Display P3.",
    special: 'Colors beyond sRGB',
    title: 'Display P3 nebula',
    url: '/demo-data/upload/p3.jpg',
    name: 'p3.jpg',
    type: 'image/jpeg',
    bytes: 55227,
    sha256: '93fd6e2815141f1c830170067d7d2287b06a3bfb596950ac1b690501862d32a0',
    sender: 'A designer exports a picture for a wide gamut display.',
    mistake: 'Dropping the Display P3 profile before conversion changes the colors of the gas.',
    check:
      'Reading the same JPEG with and without its profile changes a channel by over 50 levels out of 255.',
    ...nebula,
    changes:
      'We resized the color view of the Eagle Nebula and assigned our Display P3 matrix profile.',
    facts: picture('jpeg', 640, 427, { profile: 'Display P3' }),
  },
  {
    id: 'apng',
    risk: 'The cover misses the moving ferry.',
    remedy: "Use format: 'webp' and omit frame to keep the animation.",
    special: 'The cover leaves out the ferry',
    title: 'Animated ferry',
    url: '/demo-data/upload/crossing.png',
    name: 'crossing.png',
    type: 'image/png',
    bytes: 79313,
    sha256: '2ce4a739d754b58948713f57cf07a3477a2d65d9dc293733554428b4f0087240',
    sender: 'An illustrator sends a looping PNG with a still cover.',
    mistake: 'Reading only the poster shows an empty harbor and misses the ferry.',
    check:
      'The poster precedes the first frame control. Each of the 12 animation frames shows a moving ferry.',
    ...project,
    changes:
      'We added the ferry from the edited harbor to 12 frames and kept the empty harbor as the poster.',
    facts: picture('png', 640, 400, { frames: 12, pictures: ['poster', 'animation'] }),
  },
  {
    id: 'large',
    risk: 'One full pixel buffer takes 96 MB.',
    remedy: 'Check explainConvertMany and set maxManagedBytes.',
    special: '96 MB for one pixel buffer',
    title: '24 MP photo',
    url: geyser,
    name: 'geyser.jpg',
    type: 'image/jpeg',
    bytes: 1534636,
    sha256: 'a0350082cc3561ecae3c776ed32eb82becc5e27907a7a9d99d0916d959d1c6fc',
    sender: 'A visitor sends a full size camera photo.',
    mistake: 'A limit on file bytes alone admits a photo that needs 96 MB for one full RGBA copy.',
    check: 'Chrome 159 returned 96,000,000 bytes from getImageData for 6,000 × 4,000 pixels.',
    ...usgs,
    changes:
      'We reuse the memory guide JPEG at its original size. Distant visitors are visible on the boardwalk.',
    facts: picture('jpeg', 6000, 4000),
  },
  {
    id: 'psd',
    risk: 'A flat copy loses the layers.',
    remedy: 'Choose dataset: 1 for the first layer. Keep the PSD for editing.',
    special: 'The title has its own layer',
    title: 'Layered poster',
    url: '/demo-data/upload/poster.psd',
    name: 'poster.psd',
    type: 'image/vnd.adobe.photoshop',
    bytes: 44679,
    sha256: '69bfe10db782529779d12fcb822f14c2ba29847cf1a9f4bbe796234ac35050ed',
    sender: 'A designer sends the editable poster for a ferry service.',
    mistake: 'Keeping only the flat preview loses the separate title.',
    check: 'The PSD has two pixel layers called Skyline and Title. The merged image is 640 × 516.',
    ...project,
    changes: 'We added a title band below the harbor and stored both layers and their composite.',
    facts: picture('psd', 640, 516, { pictures: ['composite', 'Skyline', 'Title'] }),
  },
  {
    id: 'renamed',
    risk: 'The name says JPEG while the bytes say WebP.',
    remedy: 'Use describe: true and check source.declared.',
    special: 'The name disagrees with the bytes',
    title: 'WebP named JPG',
    url: '/demo-data/upload/island.webp',
    name: 'island.jpg',
    type: 'image/jpeg',
    bytes: 21170,
    sha256: 'd5dbf0602100de18d33a8e231fbe9b43a741bf5511e6c4548be14a907d4dbe50',
    sender: 'A shop owner renames a downloaded WebP to pass a JPEG filter.',
    mistake: 'Trusting the file name and MIME type sends WebP bytes to a JPEG reader.',
    check:
      'The name ends in .jpg and the type says image/jpeg. The bytes start with RIFF and identify WebP.',
    ...project,
    changes:
      'We encoded the Gull Island map as WebP and give the browser a misleading name and type.',
    facts: picture('webp', 640, 441),
  },
  {
    id: 'raw',
    risk: 'A preview can hide the sensor data.',
    remedy: 'Check LEVEL_USED and keep the DNG for editing.',
    special: 'A sensor pattern and a JPEG',
    title: 'RAW with preview',
    url: '/demo-data/upload/bay.dng',
    name: 'bay.dng',
    type: 'image/x-adobe-dng',
    bytes: 149182,
    sha256: '9d0e30c7637bf1f0c4298761005a5d7fbdc9604a596168decfeb5136fa649619',
    sender: 'A photographer sends a DNG with a JPEG preview.',
    mistake: 'Extracting the JPEG alone leaves out the sensor samples.',
    check: 'The first directory contains an RGGB mosaic. The second holds a JPEG of the same size.',
    credit: 'Landsat image courtesy of the U.S. Geological Survey.',
    source: 'https://purejsimage.com/demo-data/app/SOURCES.md',
    licence: 'US public domain',
    changes:
      'We sampled a Bayer mosaic from a crop of the Landsat 7 color image of 29 June 2002 and embedded a JPEG. This is simulated camera data.',
    facts: picture('dng', 432, 288, { pictures: ['mosaic', 'preview'] }),
  },
  {
    id: 'depth',
    risk: 'A flat copy loses the distance map.',
    remedy: 'Check source.pictures for depth and keep the original.',
    special: 'A map of near and far objects',
    title: 'Depth picture',
    url: '/demo-data/upload/depth.jpg',
    name: 'depth.jpg',
    type: 'image/jpeg',
    bytes: 64749,
    sha256: '8621f1a772db1ebcc76599d4def42694974914c176f1713d7e74c086914312a7',
    sender: 'A camera app sends a JPEG with depth for adjusting background blur.',
    mistake: 'Saving only the visible pixels loses the distance to the skyline and water.',
    check:
      'The original XMP contains a 640 × 400 GDepth PNG. A canvas PNG in Chrome 159 has no GDepth data.',
    ...project,
    changes:
      'We drew a depth map for the harbor illustration and put it in XMP. The distances are invented.',
    facts: picture('jpeg', 640, 400, { pictures: ['main', 'depth map'] }),
  },
  {
    id: 'bmp',
    risk: 'An old screenshot can take extra space.',
    remedy: "Try format: 'webp' and compare the bytes.",
    special: 'Compressed rows of pixels',
    title: 'Old Windows screenshot',
    url: '/demo-data/upload/billing.bmp',
    name: 'billing.bmp',
    type: 'image/bmp',
    bytes: 33962,
    sha256: '5f527dddf47f51482fe1778208e1b36c947eb9736adadbc958e0b09124f64648',
    sender: 'A customer attaches a billing screen saved by an older program.',
    mistake: 'Assuming every BMP stores one RGB triple per pixel gives the wrong row length.',
    check:
      'The header says eight bits per pixel with run length compression. Even one uncompressed RGB copy needs 798,720 bytes.',
    ...project,
    changes: 'We reduced the fictional billing screen to 128 colors and saved an RLE8 bitmap.',
    facts: picture('bmp', 640, 416),
  },
  {
    id: 'cut',
    risk: 'Reading an incomplete scan can leave a gray block.',
    remedy: 'Leave tolerantDecoding off. Ask for the complete file.',
    special: 'The last rows are missing',
    title: 'Interrupted JPEG',
    url: '/demo-data/upload/cut.jpg',
    name: 'cut.jpg',
    type: 'image/jpeg',
    bytes: 33580,
    sha256: '5c971d45619104da61fd9ebfe3f4d758cd20710036490fffdbdfe18553dda656',
    sender: 'A mobile connection drops halfway through a photo transfer.',
    mistake: 'Checking dimensions alone accepts an incomplete JPEG.',
    check: 'The header promises 720 × 480 pixels. Strict decoding stops after 255 rows.',
    ...nebula,
    changes: 'We kept only the first 33,580 bytes of the color view of the Eagle Nebula.',
    facts: picture('jpeg', 720, 480),
  },
]
export const quickAnswer =
  'Get upright web copies with camera tags removed. See what changed, what was left out and how much memory the copies need. Your picture stays in this browser.'
