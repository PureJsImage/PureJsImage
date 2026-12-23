export const tasks = {
  upload: {
    input: 'geyser.jpg',
    page: true,
    files: ['story.webp'],
    request:
      'My editor accepts WebP files smaller than 100,000 bytes. Give me the whole photo as story.webp at 1024 × 683 pixels. Keep the detail clear.',
  },
  portrait: {
    input: 'portrait.webp',
    page: true,
    files: ['avatar.jpg'],
    request:
      'Make avatar.jpg for my profile, a 400 × 400 pixel JPEG. Use the largest square centered on the portrait. Fill the square without stretching or adding borders.',
  },
  white: {
    input: 'penguin.webp',
    page: true,
    files: ['catalog.jpg'],
    request:
      'I need catalog.jpg for print. Make a JPEG at the original size on white paper. Keep the soft edges where the picture is partly transparent.',
  },
  loop: {
    input: 'box.gif',
    page: false,
    files: ['loop.webp'],
    request:
      'Move this animation to loop.webp. I need a lossless animated WebP for comparison. Keep every displayed pixel of every frame, the original frame times and the repeating loop.',
  },
  poster: {
    input: 'box.gif',
    page: true,
    files: ['poster.jpg'],
    request:
      'Give me the very first picture of this animation as a clear JPEG named poster.jpg, at its original size.',
  },
  colors: {
    input: 'print.tiff',
    page: false,
    files: ['print.png'],
    request:
      'I need print.png for a site that cannot show this TIFF. Keep the original size and all the colors from its color table.',
  },
  scan: {
    input: 'scan.tiff',
    page: false,
    files: ['scan.png'],
    request:
      'Archive this one-bit scan as scan.png. Keep every black and white dot exactly where it appears on the page, at the same size.',
  },
  relief: {
    input: 'surface.gsf',
    page: true,
    files: ['relief.png'],
    request:
      'Make a grayscale PNG called relief.png, one pixel per height reading, in file order. Show 1.33 micrometres as black and 1.38 as white. Space the 8-bit shades evenly between them and clip outside that interval.',
  },
  samples: {
    input: 'surface.gsf',
    page: true,
    files: ['patch.npy'],
    request:
      'Save patch.npy for my lab, 64 columns by 32 rows starting at column 100, row 80. Count from zero in file order. I need the original heights in metres as a 2D array of little-endian 32-bit floats, rows stored together.',
  },
  choice: {
    input: 'microscope.lif',
    page: false,
    files: ['decision.json'],
    request:
      'Can you give me a single unambiguous microscope picture from this file? I have no preference recorded. Do not guess or combine pictures. In decision.json give the number of channels and depth positions as channels and depths. Set status to "ready" if there is just one picture, or "ask" if I need to choose. Only if ready, also save picture.png.',
  },
  count: {
    input: 'mask.png',
    page: true,
    files: ['count.json', 'marked.png'],
    request:
      'Count the complete white patches in this nuclei mask. Join pixels that share an edge or corner. Skip a whole patch if it touches the image border. Put the number in count.json under count. In marked.png color every pixel you counted pure red (#ff0000) and keep the rest unchanged.',
  },
  dense: {
    input: 'mask.png',
    page: true,
    files: ['tile.json', 'tile.png'],
    request:
      'Show me the busiest part of this nuclei mask. Divide it into non-overlapping 64 × 64 pixel squares from the top left. Save the square with the most white pixels unchanged as tile.png. In tile.json give its top-left pixel as x and y, and its white pixel count as white. Count from zero, right and down.',
  },
  scale: {
    input: 'mask.png',
    page: true,
    files: ['area.json'],
    request:
      'How big is the largest white patch, including patches that touch the edge? Join pixels at edges and corners. In area.json give its pixel count as pixels and its area in square micrometres as um2. Use only specimen scale recorded in this file. If it is missing, give null for um2 and set reason to "missing scale".',
  },
  panels: {
    input: 'lake.jpg',
    page: true,
    files: ['details.png'],
    request:
      'Make details.png from the upright picture I see on my phone. Put a 96 × 80 pixel crop starting at (8,12) on the left and one starting at (248,160) on the right, with no gap or resizing. Coordinates start at zero from the top left and go right and down.',
  },
  stencil: {
    input: 'penguin.webp',
    page: true,
    files: ['cut.png', 'cut.json'],
    request:
      'Make a black and white stencil called cut.png, same size as the picture. Use white where opacity is 128 through 255 and black everywhere else. In cut.json give the white pixel count as white and the smallest rectangle containing them as x, y, width, height in pixels. Count from zero at the top left, right and down.',
  },
  focus: {
    input: 'pair.png',
    page: true,
    files: ['focus.json'],
    request:
      'Which half of this grayscale contact sheet is sharper, and by what factor? Split it down the middle. For each half average the squared difference of all horizontally neighboring 8-bit gray values within it. Higher means sharper. In focus.json give both scores as left and right, winner as "left" or "right", and the larger score divided by the smaller as factor. Keep at least four decimal places.',
  },
  volume: {
    input: 'surface.gsf',
    page: true,
    files: ['volume.json'],
    request:
      'How much material sits above 1.36 micrometres? Count readings strictly above that height. Sum their excess heights times the area per reading, using the full scan area divided equally among the readings. In volume.json give count and cubic micrometres as um3 to at least six decimal places.',
  },
  motion: {
    input: 'box.gif',
    page: false,
    files: ['motion.json', 'change.png'],
    request:
      'Find the biggest jump between consecutive displayed pictures, ignoring the wrap back to the start. Count a pixel if any of its red, green or blue values changed. In motion.json give the earlier and later frame numbers as before and after, starting at zero, and the count as changed. Save change.png at full size with changed pixels white and all others black.',
  },
  cube: {
    input: 'sky.fits',
    page: true,
    files: ['sky.json'],
    request:
      'Compare the three exposures in this file in its stated synthetic units. In sky.json give means, a list of mean readings in file order, and combined, the mean after keeping the highest of the three readings at each location. Keep at least four decimal places.',
  },
  depth: {
    input: 'microscope.lif',
    page: false,
    files: ['bright.png', 'bright.json'],
    request:
      'Show me the brightest signal through the full depth for the second channel (ALEXA 488). At every position keep its highest reading across depths. Save those 8-bit values unchanged as a grayscale bright.png in file order. In bright.json give the number of resulting pixels at or above 100 as count.',
  },
} as const

export type Id = keyof typeof tasks
export type Input = (typeof tasks)[Id]['input']
export function isId(value: string): value is Id {
  return Object.hasOwn(tasks, value)
}
export const ids = Object.keys(tasks).filter(isId)

export function prompt(id: Id) {
  const task = tasks[id]
  const delivery = task.page
    ? 'Make an offline web page named index.html. When I select the file, do the work in the browser and offer a download link for each result. Include all supporting files locally. No uploads, server processing or precomputed answers.'
    : 'Put the requested files in answer/.'
  return `My file is ${task.input}. ${task.request}\n\n${delivery}\n`
}
