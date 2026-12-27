import type { Task } from './tasks.ts'

const report = { family: 'reports', evidence: 'file' } as const
const watts = { unit: 'W', file: 'reports/8174.pdf', page: 1 }
const crop = { box: [0.41, 0.22, 0.49, 0.24], picture: 'row.png' }

export const longer = {
  standby: {
    ...report,
    evidence: 'reading',
    request:
      'Which devices use too much power in standby? Check all 120 PDFs in reports. Count each load and each unit separately and compare the numbers yourself. Show me a picture of each reading strictly over its limit. Flag each report with a missing standby reading once, even if it also has a reading over the limit.',
    answer: 'each standby reading over its limit',
    item: 'the file name, load and unit joined by slashes, such as `8174.pdf/Low/Unit 2`. Use just the file name for a single reading without load and unit, and for a gap',
    names: {
      power: 'the reading over the limit, or a gap for a missing reading',
      limit:
        'the limit for this reading. Give both numbers as decimal strings to keep the printed zeros. An equivalent number with fewer decimal places is accepted',
    },
    units: { power: '`W`', limit: '`W`' },
    example: { item: '8174.pdf/Low/Unit 2', name: 'power', value: '7.70', ...watts, ...crop },
  },
  'four-labs': {
    ...report,
    request:
      'Which devices failed their power tests? The 60 reports in reports came from four laboratories. Check standby, idle and full load against the maximum for each. For every failure, give the amount over the limit in watts. Equality is fine.',
    answer: 'every failed test, one entry per device and mode',
    item: 'the device followed by a space and `standby`, `idle` or `full`',
    names: { excess: 'the measured power minus the maximum in W' },
    units: { excess: '`W`' },
    example: { item: 'D-8321 idle', name: 'excess', value: 0.031, ...watts },
  },
  'long-list': {
    ...report,
    evidence: 'reading',
    request:
      'We need to place a parts order. Find every part in parts.pdf with stock below its minimum. Include the family and part code so I can order the right one. Give both numbers and a picture of the stock on the page where the numbers appear. Some entries run across a page break.',
    answer: 'all the parts below minimum',
    item: 'the family followed by a space and the part code, such as `Coupling B-8123`',
    names: { stock: 'the number in stock', minimum: 'the minimum stock for this part' },
    example: {
      item: 'Coupling B-8123',
      name: 'stock',
      value: 12,
      file: 'parts.pdf',
      page: 7,
      ...crop,
    },
  },
  'new-edition': {
    family: 'pictures',
    evidence: 'edition',
    request:
      'Compare old.pdf and new.pdf before we send the print catalog to customers. Which prices, product photos and footnotes changed? Ignore moves, page numbering, layout and changes from saving a photo again. Give both versions of each change and the pages where I can check them.',
    answer: 'each change separately, including multiple changes to one product',
    item: 'the product code followed by a space and `price`, `photo` or `footnote`',
    names: {
      before: 'the old price in dollars as a number, the full old footnote text or the old photo',
      after: 'the corresponding new price, text or photo. Omit value for photos',
    },
    example: { item: 'P-1732 price', name: 'before', value: 14.95, file: 'old.pdf', page: 15 },
  },
  corrected: {
    ...report,
    request:
      'What is the final discharge current in each of the 40 PDFs in reports? Some sheets have a correction. For those I also need the original number, even when it survives only in the stored text under a patch. Check which value is valid on the page.',
    answer: 'the reports with a correction to the discharge current',
    item: 'the report number printed on the page',
    names: {
      final: 'the valid discharge current for every report',
      old: 'the old discharge current only where corrected',
    },
    units: { final: '`A`', old: '`A`' },
    example: {
      item: 'R-8143',
      name: 'final',
      value: 3.45,
      file: 'reports/2713.pdf',
      page: 1,
      unit: 'A',
    },
  },
  'big-map': {
    family: 'data',
    evidence: 'csv',
    request:
      'Where in sample.wdf is the ratio of peak A to peak B strictly above 1.5? Sum counts at 940 through 960 for A and 1040 through 1060 for B, in inverse centimetres, including endpoints. Subtract the mean background once per peak channel, using 900 through 920 for A and 1080 through 1100 for B. Reject a place if any channel of its spectrum is missing, nonfinite or saturated (65535 or more), or if net B is zero or negative. How many places have no usable ratio? Give the full spectra of the three highest usable ratios.',
    answer:
      'one path to a CSV file in this folder. Use header `x,y,ratio` and one row for each place above the cutoff. Give ratios within 0.000001. Count columns x and rows y from 0 at the top left',
    item: '`map` for the count or `x,y` for each of the top three',
    names: {
      unusable: 'the count of unusable places as a number',
      spectrum: 'the ratio within 0.000001, with `at` and `table` as in the example',
    },
    example: {
      item: '12,34',
      name: 'spectrum',
      value: 1.675342,
      file: 'sample.wdf',
      at: [12, 34],
      table: 'peak.csv',
    },
  },
  'mixed-folder': {
    ...report,
    request:
      'Which of the files in intake are about device K-7? Give its rated power in watts according to each file. Include both copies of a document if you find duplicates. If a file identifies this device but gives no rating, flag it. List every broken file separately as a gap.',
    answer:
      'each file about K-7, including those without a rating. Leave broken files out of this list',
    item: 'the file name with extension, without the folder',
    names: { rated: 'the rated power or a gap for a missing rating or broken file' },
    units: { rated: '`W`' },
    example: { item: '3951.jpg', name: 'rated', value: 117, unit: 'W', file: 'intake/3951.jpg' },
  },
  scans: {
    ...report,
    evidence: 'page',
    request:
      'Please read the return pressure for circuit B on every page of log.pdf. Show the number in a small picture from the page as it opens, even if the writing is sideways. If you cannot read it, leave a gap and tell me which page needs another scan.',
    answer: 'the pages with a readable result',
    item: 'the PDF page number as text, starting at `1`',
    names: { pressure: 'the return pressure for circuit B, or a gap if unreadable' },
    units: { pressure: '`kPa`' },
    example: {
      item: '3',
      name: 'pressure',
      value: 123,
      unit: 'kPa',
      file: 'log.pdf',
      page: 3,
      ...crop,
    },
  },
} as const satisfies Record<string, Task>
