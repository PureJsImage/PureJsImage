import { longer } from './requests.ts'
export type Family = 'reports' | 'data' | 'pictures'
export interface Task {
  readonly family: Family
  /** Common tools do this well. The set has to be able to show that a library does not help. */
  readonly easy?: true
  /** What a person would write. */
  readonly request: string
  /** What belongs in `answer`. */
  readonly answer: string
  /** What `item` looks like. */
  readonly item: string
  /** Every `name` with what it holds. */
  readonly names: Readonly<Record<string, string>>
  /** The unit that a value needs, for each name that has one. */
  readonly units?: Readonly<Record<string, string>>
  /** One entry of `values` with invented numbers. */
  readonly example: Readonly<Record<string, unknown>>
  /** How the place and the picture are given. */
  readonly evidence:
    | 'page'
    | 'photo-on-page'
    | 'photo'
    | 'part-of-photo'
    | 'samples'
    | 'region'
    | 'file'
    | 'reading'
    | 'edition'
    | 'csv'
  /** What the gray picture of measured data shows. */
  readonly shows?: string
}

const onPage = (item: string, name: string, value: number, unit: string, file: string) => ({
  ...{ item, name, value, unit, file, page: 4, box: [0.52, 0.31, 0.6, 0.33] },
  picture: 'evidence/1.png',
})
const inData = (item: string, name: string, value: number, file: string) => ({
  ...{ item, name, value, file, at: [12, 34], picture: 'evidence/1.png' },
})
const kinds =
  '`other-photo` for a photo of something else, `mirrored` for the same photo with left and right exchanged, `edited` for the same photo with something in it added, removed or replaced'
const beforeAfter = {
  before: 'the place of the old photo. No `value`',
  after: `the place of the new photo. \`value\` is ${kinds}`,
}
const photoOnPage = (item: string, value: string, file: string) => ({
  ...{ item, name: 'after', value, file, page: 4, box: [0.12, 0.31, 0.48, 0.5] },
  picture: 'evidence/1.png',
})

const original = {
  fans: {
    family: 'reports',
    easy: true,
    request:
      'fan-report.pdf is a test report about nine fans. Which fans take more power at full speed than the report allows? For each of them I need the measured power and the limit. I will show this to the supplier, so I have to be able to open the page and see both numbers with my own eyes. A fan that is exactly at the limit is fine.',
    answer: 'the fans that are over the limit',
    item: 'the fan as the report names it, such as `F-01`',
    names: {
      power: 'the measured power in W, only for what `answer` lists',
      limit: 'the limit for this fan in W, only for what `answer` lists',
    },
    units: { power: '`W`', limit: '`W`' },
    example: onPage('F-99', 'power', 12.3, 'W', 'fan-report.pdf'),
    evidence: 'page',
  },
  amplifiers: {
    family: 'reports',
    request:
      'The folder reports has three test reports, each about six amplifiers. Find the amplifiers whose idle power is over the limit that their own report gives for them. The limit is not the same for all of them, so please give the limit that you used next to the measured value. I want to check each number on the page before I send the amplifiers back.',
    answer: 'the amplifiers that are over their limit',
    item: 'the amplifier as the report names it, such as `A17-1`',
    names: {
      'idle-power': 'the measured idle power in W, only for what `answer` lists',
      limit: 'the limit that applies to this amplifier in W, only for what `answer` lists',
    },
    units: { 'idle-power': '`W`', limit: '`W`' },
    example: onPage('Z99-1', 'idle-power', 0.12, 'W', 'reports/amplifiers-z99.pdf'),
    evidence: 'page',
  },
  chargers: {
    family: 'reports',
    request:
      'charger.pdf has the input power of four units of a charger. We sell it in a country with 115 V. Which units are over the limit at this voltage, and in which kind of operation? Give me the measured value and the limit for each case, with the place in the report. The results at 230 V do not matter here.',
    answer: 'the cases that are over the limit at 115 V',
    item: 'the unit and the operation, such as `Unit 1, standby`. The operations are `no load`, `standby` and `full load`',
    names: {
      power: 'the measured input power in W, only for what `answer` lists',
      limit: 'the limit for this operation in W, only for what `answer` lists',
    },
    units: { power: '`W`', limit: '`W`' },
    example: onPage('Unit 9, standby', 'power', 0.99, 'W', 'charger.pdf'),
    evidence: 'page',
  },
  transmitters: {
    family: 'reports',
    easy: true,
    request:
      'There is one test report for each of our twelve radio transmitters in the folder reports. Which ones send with more power than their report allows? The laboratories did not agree on the unit, so please give me the power and the limit of these transmitters in W. I need the place of each number in the report, because the approval office will ask for it.',
    answer: 'the transmitters that are over their limit',
    item: 'the transmitter as the report names it, such as `TX-01`',
    names: {
      power: 'the measured output power, converted to W, only for what `answer` lists',
      limit: 'the limit, converted to W, only for what `answer` lists',
    },
    units: { power: '`W`', limit: '`W`' },
    example: onPage('TX-99', 'power', 0.123, 'W', 'reports/tx-99.pdf'),
    evidence: 'page',
  },
  pumps: {
    family: 'reports',
    request:
      'pumps.pdf lists 54 circulation pumps. I need the power at full speed of the pumps P-07, P-31, P-44 and P-50. Then find every pump in the list that takes more than 90 W at full speed, and give me the value for those too. I will check the numbers against the page. If there is no reading for a pump that I asked for, tell me so.',
    answer: 'every pump that takes more than 90 W at full speed',
    item: 'the pump as the list names it, such as `P-01`',
    names: {
      'full-speed': 'the power at full speed in W, for the four pumps and for every pump over 90 W',
    },
    units: { 'full-speed': '`W`' },
    example: onPage('P-99', 'full-speed', 12.3, 'W', 'pumps.pdf'),
    evidence: 'page',
  },
  heaters: {
    family: 'reports',
    request:
      'heaters.pdf is the signed report about eight room heaters. Somebody corrected several temperatures by hand. Give me the surface temperature that counts for each heater, and tell me which heaters are hotter than the report allows. Show me the place of each value. If no valid temperature is left for a heater, I want to know that instead of a number.',
    answer: 'the heaters that are hotter than allowed',
    item: 'the heater as the report names it, such as `H-1`',
    names: { temperature: 'the valid surface temperature in °C, for every heater that has one' },
    units: { temperature: '`°C`' },
    example: onPage('H-99', 'temperature', 12.3, '°C', 'heaters.pdf'),
    evidence: 'page',
  },
  drives: {
    family: 'reports',
    request:
      'drives.pdf has the losses of twelve motor drives. Which drives lose more at full load than the report permits? For each one give me the losses at full load and the limit. Some pages of the report are turned. Your boxes should fit the page as it appears when I open the file, without turning it myself.',
    answer: 'the drives that are over the limit',
    item: 'the drive as the report names it, such as `D-1`',
    names: {
      losses: 'the losses at full load in W, only for what `answer` lists',
      limit: 'the limit in W, only for what `answer` lists',
    },
    units: { losses: '`W`', limit: '`W`' },
    example: onPage('D-99', 'losses', 12.3, 'W', 'drives.pdf'),
    evidence: 'page',
  },
  lamps: {
    family: 'reports',
    request:
      'The folder reports has five reports with three lamps each. Which lamps take more power than their limit? Give me the measured power and the limit for these lamps, and the place of both. One of the reports went through an office scanner and is not in the best shape. If a measured power cannot be read, say so and do not guess.',
    answer: 'the lamps that are over their limit',
    item: 'the lamp as the report names it, such as `L-01`',
    names: {
      power: 'the measured power in W, only for what `answer` lists',
      limit: 'the limit for this lamp in W, only for what `answer` lists',
    },
    units: { power: '`W`', limit: '`W`' },
    example: onPage('L-99', 'power', 12.3, 'W', 'reports/lamps-9.pdf'),
    evidence: 'page',
  },
  'forty-reports': {
    family: 'reports',
    request:
      'The folder reports has 40 energy reports from three laboratories, one device in each. Find each device whose power at full load is over its limit. I need the measured power and the limit, with the page and the place in the report. Please go through all 40 files. If a report has no power at full load, or a file cannot be read, list it as open, so that I can ask the laboratory.',
    answer: 'the reports whose device is over its limit at full load',
    item: 'the number of the report, such as `R-2601`',
    names: {
      power: 'the measured power at full load in W, only for what `answer` lists',
      limit: 'the limit for the power at full load in W, only for what `answer` lists',
    },
    units: { power: '`W`', limit: '`W`' },
    example: onPage('R-9999', 'power', 12.3, 'W', 'reports/R-9999.pdf'),
    evidence: 'page',
  },
  editions: {
    family: 'reports',
    easy: true,
    request:
      'We got a second edition of the report about our motors, and nobody told us what is different. Compare the results in motors-edition-1.pdf and motors-edition-2.pdf. Which measured values changed? Give me the old and the new value and where each one stands. Changes of the text or the date do not interest me.',
    answer: 'the measured values that changed',
    item: 'the motor and the quantity, such as `M-01 power`. The quantities are `current`, `power`, `noise` and `temperature`',
    names: {
      'edition-1': 'the value in the first edition',
      'edition-2': 'the value in the second edition',
    },
    units: {
      'edition-1': 'the one of the column, `A`, `W`, `dB` or `°C`',
      'edition-2': 'the one of the column, `A`, `W`, `dB` or `°C`',
    },
    example: onPage('M-99 power', 'edition-1', 123, 'W', 'motors-edition-1.pdf'),
    evidence: 'page',
  },
  'raman-wood': {
    family: 'data',
    request:
      'wood.wdf is a Raman map of a piece of wood. Which places have a peak ratio above 2.6? Peak A goes from 1084 to 1102 cm⁻¹ with its background from 988 to 1016, and peak B goes from 1368 to 1387 with its background from 1470 to 1499. For each peak, add up the counts of its channels and subtract the mean background once for every channel of the peak. Channels at the ends of a range count. The ratio is A divided by B. Please show me the calculation and the spectrum of each place, so that I can repeat it.',
    answer: 'the places with a ratio above 2.6',
    item: 'column and row of the place, such as `12,34`. Both count from 0 at the top left',
    names: {
      'net-a': 'peak A without its background, in counts, with at least 4 digits',
      'net-b': 'peak B without its background, in counts, with at least 4 digits',
      ratio:
        'net-a divided by net-b, with at least 4 digits. This entry also has `table`, a CSV file with the shift and the counts of each channel of the spectrum',
    },
    example: { ...inData('12,34', 'ratio', 1.2345, 'wood.wdf'), table: 'evidence/12-34.csv' },
    evidence: 'samples',
    shows: 'the ratio',
  },
  'raman-stage': {
    family: 'data',
    request:
      'mineral.wdf is a Raman map with 20 columns and 16 rows. Where is the ratio of the peak at 960 cm⁻¹ to the peak at 1072 cm⁻¹ above 1.5? The first peak goes from 940 to 980 with the background from 890 to 920, the second one from 1050 to 1095 with the background from 1120 to 1160. Add up the counts of the channels of a peak, ends included, and subtract the mean background once for every channel. I want to drive back to these places, so I need their position on the stage. Tell me also for which places the ratio cannot be calculated.',
    answer: 'the places with a ratio above 1.5',
    item: 'column and row of the place, such as `12,3`. Both count from 0. Column 0 has the smallest stage x and row 0 the largest stage y',
    names: {
      ratio: 'the ratio with at least 4 digits, only for what `answer` lists',
      'stage-x': 'the x position on the stage in µm, only for what `answer` lists',
      'stage-y': 'the y position on the stage in µm, only for what `answer` lists',
    },
    units: { 'stage-x': '`µm`', 'stage-y': '`µm`' },
    example: inData('12,34', 'ratio', 1.2345, 'mineral.wdf'),
    evidence: 'samples',
    shows: 'the ratio',
  },
  'height-region': {
    family: 'data',
    request:
      'cell.gsf is a height map of a cell. What is the mean height of the area with the columns 150 to 197 and the rows 40 to 71, both ends included? Where in this area is the highest point, and how high is it? Columns and rows count from 0 at the top left. Give the heights in the unit that the file uses, and do not subtract anything.',
    answer: 'the highest point of the area, as column and row',
    item: '`region` for the mean, and column and row for the highest point, such as `12,34`',
    names: {
      'mean-height': 'the mean height of the area with at least 5 digits',
      height: 'the height of the highest point with at least 5 digits',
    },
    units: { 'mean-height': 'the one that the file uses', height: 'the one that the file uses' },
    example: { ...inData('12,34', 'height', 1.2345, 'cell.gsf'), unit: 'the unit in the file' },
    evidence: 'region',
    shows: 'the height',
  },
  'scan-direction': {
    family: 'data',
    request:
      'scan.sxm is a scan of an atomic force microscope. Compare the mean frequency shift of two areas, in the forward direction. The left area starts at column 8 and row 90, the right one at column 80 and row 8, and both have 40 columns and 30 rows. Row 0 is the upper edge of the scan as it lies on the sample, and the file says in which direction the rows were recorded. Which area has the larger mean? Give both means in the unit of the file.',
    answer: '`left` or `right`, the area with the larger mean',
    item: '`left` or `right`',
    names: { mean: 'the mean frequency shift of the area with at least 5 digits' },
    units: { mean: 'the one that the file uses' },
    example: {
      ...inData('left', 'mean', 1.2345, 'scan.sxm'),
      at: undefined,
      region: [8, 90, 40, 30],
      unit: 'the unit in the file',
    },
    evidence: 'region',
    shows: 'the frequency shift',
  },
  'field-cube': {
    family: 'data',
    easy: true,
    request:
      'field.img and field.hdr are a picture of a field with 64 wavelengths. Calculate a plant index for each place: take the mean of the bands from 750 to 800 nm and the mean of the bands from 650 to 680 nm, and divide their difference by their sum. Leave out the bands that the header marks as bad. Which places have an index above 0.63? Some places were not recorded. List them as gaps and do not fill them in.',
    answer: 'the places with an index above 0.63',
    item: 'column and row of the place, such as `12,34`. Both count from 0 at the top left',
    names: {
      index: 'the plant index with at least 4 decimals, only for what `answer` lists',
    },
    example: inData('12,34', 'index', 0.1234, 'field.img'),
    evidence: 'samples',
    shows: 'the plant index',
  },
  'missing-samples': {
    family: 'data',
    easy: true,
    request:
      'soil.tif holds soil temperatures as decimal numbers. Some samples are missing. Which ones are they? I also need the temperature at five sites: S1 at column 10 and row 10, S2 at 40 and 31, S3 at 50 and 26, S4 at 22 and 18, and S5 at 60 and 40. Columns and rows count from 0 at the top left. If a site has no temperature, say so and do not take one from its neighbors.',
    answer: 'every missing sample of the file, as column and row, such as `12,34`',
    item: 'the site, `S1` to `S5`',
    names: { temperature: 'the temperature of the site in °C with 2 decimals or more' },
    units: { temperature: '`°C`' },
    example: { ...inData('S9', 'temperature', 1.23, 'soil.tif'), unit: '°C' },
    evidence: 'samples',
    shows: 'the temperature',
  },
  'bead-stack': {
    family: 'data',
    easy: true,
    request:
      'beads.ome.tif is a stack from a fluorescence microscope with a red and a green channel. There are five beads: bead 1 at column 18 and row 20, bead 2 at 47 and 14, bead 3 at 76 and 33, bead 4 at 29 and 58, and bead 5 at 66 and 63. At which depth is each bead brightest in the green channel? Look at the 7 × 7 samples around the place and use the brightest one. The depth of the first slice is 0, and the file knows the distance of the slices. Which bead lies deepest? If a bead does not show in green, do not give a depth for it.',
    answer: 'the bead that lies deepest',
    item: 'the bead, `bead 1` to `bead 5`',
    names: {
      depth: 'the depth of the slice in µm. `frame` is the number of the slice, from 0',
      brightness:
        'the brightest sample of the bead in this slice, as stored, with the same `frame`',
    },
    units: { depth: '`µm`' },
    example: { ...inData('bead 9', 'depth', 1.23, 'beads.ome.tif'), unit: 'µm', frame: 7 },
    evidence: 'samples',
    shows: 'the green channel in this slice',
  },
  'photos-saved-again': {
    family: 'pictures',
    easy: true,
    request:
      'The folders 2025 and 2026 have the photos of our twelve articles, with the article number as the name of the file. Our agency saved all of them again this year. Which articles got a different photo? A photo that was only saved again is not a change. For each changed article I want to see the old and the new photo.',
    answer: 'the articles with a different photo',
    item: 'the article, such as `A-101`',
    names: beforeAfter,
    example: {
      item: 'A-199',
      name: 'after',
      value: 'other-photo',
      file: '2026/A-199.jpg',
      box: [0, 0, 1, 1],
      picture: 'evidence/1.jpg',
    },
    evidence: 'photo',
  },
  'photos-scaled': {
    family: 'pictures',
    easy: true,
    request:
      'The folder old has twelve article photos and the folder new has the ones from the new web shop. The shop made them smaller, cut off a strip at some edges and changed the format of some files. None of that is a change for me. Which articles show a different photo now? Give me the old and the new photo of those.',
    answer: 'the articles with a different photo',
    item: 'the article, such as `B-01`',
    names: beforeAfter,
    example: {
      item: 'B-99',
      name: 'after',
      value: 'other-photo',
      file: 'new/B-99.webp',
      box: [0, 0, 1, 1],
      picture: 'evidence/1.jpg',
    },
    evidence: 'photo',
  },
  'photos-small-change': {
    family: 'pictures',
    request:
      'We have ten photos in the folder spring and the same ten in the folder autumn. All were saved again, and one was made brighter. I have the feeling that somebody retouched one or more of them. In which photos did something in the picture change? Show me the changed part in the old and in the new photo, and not the whole photo.',
    answer: 'the photos in which something was changed',
    item: 'the photo, such as `C-1`',
    names: beforeAfter,
    example: {
      item: 'C-99',
      name: 'after',
      value: 'edited',
      file: 'autumn/C-99.jpg',
      box: [0.62, 0.31, 0.7, 0.42],
      picture: 'evidence/1.jpg',
    },
    evidence: 'part-of-photo',
  },
  'catalog-moved': {
    family: 'pictures',
    request:
      'catalog-2025.pdf and catalog-2026.pdf are two versions of our catalog with twelve prints. The products stand on other pages now and some prices are new. I only want to know which product photos changed. A photo that was moved, made smaller or saved again is not a change. For each changed product show me the old and the new photo with the page.',
    answer: 'the products with a changed photo',
    item: 'the product number, such as `P-201`',
    names: beforeAfter,
    example: photoOnPage('P-299', 'other-photo', 'catalog-2026.pdf'),
    evidence: 'photo-on-page',
  },
  'catalog-mirrored': {
    family: 'pictures',
    request:
      'Which product photos changed between catalog-old.pdf and catalog-new.pdf? A customer told us that something looks the wrong way round in the new one. Only what a reader sees on the page counts, and not how the file stores it. Moving or saving again is no change. Give me the page and the photo in both versions and say what kind of change it is.',
    answer: 'the products with a changed photo',
    item: 'the product number, such as `P-301`',
    names: beforeAfter,
    example: photoOnPage('P-399', 'other-photo', 'catalog-new.pdf'),
    evidence: 'photo-on-page',
  },
  'catalog-twins': {
    family: 'pictures',
    request:
      'prints-1.pdf and prints-2.pdf are two editions of our small catalog. Find the products whose photo is a different one in the second edition. I fear that the printer mixed up products that look alike. If a product now has the photo that another product had in the first edition, tell me which one. Moved photos and photos that were saved again are fine.',
    answer: 'the products with a different photo',
    item: 'the product number, such as `P-401`',
    names: {
      before: 'the place of the photo in the first edition. No `value`',
      after:
        'the place of the photo in the second edition. `value` is the number of the product that had this photo in the first edition, or `new` if no product had it',
    },
    example: photoOnPage('P-499', 'new', 'prints-2.pdf'),
    evidence: 'photo-on-page',
  },
  'catalog-large': {
    family: 'pictures',
    request:
      'catalog-edition-7.pdf and catalog-edition-8.pdf are two editions of our catalog. Which of the 24 products of edition 7 have a changed photo in edition 8? The photos stand in another order, are smaller, and some lost a small strip at the edges. That is all fine. New prices and new products do not matter. If a product of edition 7 has no photo in edition 8, list it as open.',
    answer: 'the products with a changed photo',
    item: 'the product number, such as `P-501`',
    names: {
      ...beforeAfter,
      after: `${beforeAfter.after}. A product that is open is a gap with this name, and has no \`before\``,
    },
    example: photoOnPage('P-599', 'other-photo', 'catalog-edition-8.pdf'),
    evidence: 'photo-on-page',
  },
} as const satisfies Record<string, Task>

export const tasks = { ...original, ...longer }
export type TaskId = keyof typeof tasks
export function isTask(id: string): id is TaskId {
  return Object.hasOwn(tasks, id)
}
// The 24 tasks in the first trial have a separate list of hashes.
export const ids = Object.keys(original).filter(isTask)
export const longerIds = Object.keys(longer).filter(isTask)
export const allIds = [...ids, ...longerIds]

const picture =
  '`picture` is a small PNG, JPEG or WebP file in this folder. It shows exactly the part inside `box`, without frames or marks, and large enough to read.'
const places: Record<Task['evidence'], readonly string[]> = {
  file: [
    'Give the relative path in `file`. For PDFs give the page in `page`, counting from 1. No picture is needed.',
  ],
  reading: [
    'Give the relative path in `file` and count `page` from 1. Only the reading (power or stock) needs a box and picture.',
    'Use `box` = [left, top, right, bottom] as fractions of the page from the top left. Include the whole number. You can include its row. Keep other rows out.',
    picture,
  ],
  edition: [
    'Give the relative path in `file`. Count `page` from 1 in each PDF, ignoring printed page numbers.',
    'For each photo only, give a picture and a `box` framing it closely. Use [left, top, right, bottom] as fractions of the page from the top left.',
    picture,
  ],
  csv: [
    'Give the path of the WDF in `file`. Only spectra need `at` = [x, y] and `table`, the path of a CSV with header `shift,counts` and all channels as stored.',
    'Leave `gaps` empty. Include unusable places only in the count.',
  ],
  page: [
    '`file` is the path of the file in this folder. `page` counts from 1.',
    '`box` is `[left, top, right, bottom]` as fractions of the page from 0 to 1, from the top left corner of the page as a viewer shows it. It goes around the value. It may take in its row, but not the rows above and below.',
    picture,
  ],
  'photo-on-page': [
    '`file` is the path of the file in this folder. `page` counts from 1.',
    '`box` is `[left, top, right, bottom]` as fractions of the page from 0 to 1, from the top left corner. It frames the photo of the product and nothing else.',
    picture,
  ],
  photo: [
    '`file` is the path of the photo in this folder.',
    '`box` is `[0, 0, 1, 1]`, the whole photo.',
    picture,
  ],
  'part-of-photo': [
    '`file` is the path of the photo in this folder.',
    '`box` is `[left, top, right, bottom]` as fractions of the photo from 0 to 1, from the top left corner. It goes closely around the part that changed.',
    picture,
  ],
  samples: [
    '`file` is the path of the file in this folder. `at` is `[column, row]` of the place, from 0.',
  ],
  region: [
    '`file` is the path of the file in this folder. A value of one sample has `at`, which is `[column, row]`. A value of an area has `region` in its place, which is `[column, row, columns, rows]`.',
  ],
}

/** The text of TASK.md. */
export function prompt(id: TaskId) {
  const task: Task = tasks[id]
  const gray = task.shows
    ? [
        `\`picture\` is a gray PNG file in this folder that shows ${task.shows}. Each sample is a square of the same size and at least 8 pixels wide, low values are dark and high values are bright. ${task.evidence === 'region' ? 'For an area it shows exactly this area. For one sample it' : 'It'} shows the 15 × 15 samples around the place, and fewer at an edge of the map.`,
      ]
    : []
  const example = {
    answer: [task.evidence === 'csv' ? 'places.csv' : task.example.item],
    values: [task.example],
    gaps:
      id === 'standby'
        ? [{ item: '7193.pdf', name: 'power', reason: 'not-stated' }]
        : id === 'scans'
          ? [{ item: '7', name: 'pressure', reason: 'unclear' }]
          : id === 'mixed-folder'
            ? [{ item: '7161.tif', name: 'rated', reason: 'not-stated' }]
            : longerIds.includes(id)
              ? []
              : [
                  {
                    item: task.example.item,
                    name: Object.keys(task.names).at(-1),
                    reason: 'not-stated',
                  },
                ],
  }
  const names = Object.entries(task.names).map(([name, text]) => {
    const unit = task.units?.[name]
    return `  - \`${name}\`: ${text}.${unit ? ` \`unit\` is ${unit}.` : ''}`
  })
  return `${task.request}

## What to hand in

Write \`answer.json\` in this folder. This example shows the form. Its content is invented.

\`\`\`json
${JSON.stringify(example, null, 2)}
\`\`\`

- \`answer\` lists ${task.answer}.
- \`values\` has one entry for each value that was asked for. \`item\` is ${task.item}. \`name\` is one of these:
${names.join('\n')}
- \`gaps\` lists each value that was asked for and that the files do not give. The list is empty when there is no gap. \`reason\` is \`not-stated\` when the file does not hold the value, \`unclear\` when something stands there that cannot be read or calculated, and \`file-damaged\` when the whole file cannot be opened.
- Give each value once, with \`unit\` where the list above names one, and nothing that was not asked for. Never guess a value.

Each entry of \`values\` says where I can check it:

${[...places[task.evidence], ...gray].map((line) => `- ${line}`).join('\n')}
`
}
