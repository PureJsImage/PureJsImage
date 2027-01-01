import { resolveMeasurementLimits } from '../analysis/measurements/source.ts'
import { commandName } from '../collect/name.ts'
import { invalidInput } from '../errors.ts'
import { inspectionLimits } from '../inspect/limits.ts'
import { nearest } from './arguments.ts'

const sourceFlags = '--reader wdf|bcf|envi|sentinel2 --input FILE [--limits LIMITS.json]'
const registeredFlags =
  '--reader edax|bcf --registered --input FILE [--image FILE] [--spc FILE] [--ipr FILE [--ipr-sha256 DIGEST]]'
const exampleInput = '--reader wdf --input raman.wdf'
const selectionFlags =
  '[--reader ID] [--dataset N | --page N] [--level N] [--axes X,Y] [--at AXIS=N] [--channel N|NAME] [--frame N] [--tolerant-decoding partial] [--limits FILE]'
const programFlags = `[--input NAME=FILE] ${selectionFlags}`

interface Usage {
  /** The line of `purejsimage --help`. */
  readonly line: string
  readonly commands: readonly string[]
  readonly examples: readonly string[]
  readonly result: string
  /** What else its page says. */
  readonly about?: readonly ('urls' | 'readers' | 'measurement' | 'inspection')[]
}

// The most used commands come first.
const usage = {
  inspect: {
    line: 'inspect FILE: what is in the file, such as its size, planes and units',
    commands: [
      'inspect FILE|URL [--reader ID] [--dataset INDEX | --page N] [--limits LIMITS.json]',
      'inspect --input FILE|URL [--reader ID] [--dataset INDEX | --page N] [--limits LIMITS.json]',
      `inspect ${sourceFlags} [--verbose]`,
      `inspect ${registeredFlags}`,
      'inspect --reader mla-xpoints --input FILE [--jkf FILE]',
      'inspect --reader tofwerk --input FILE',
    ],
    examples: [
      'purejsimage inspect old-faithful.jpg',
      `purejsimage inspect ${exampleInput} --verbose`,
    ],
    result: 'Check datasets, calibration, raw reads, missing companions and available operations.',
    about: ['urls', 'readers', 'measurement', 'inspection'],
  },
  view: {
    line: 'view FILE: a picture to look at, what it hides, and the way back to pixels of the file',
    commands: [
      'view FILE|URL [--fonts DIR|none] [--zoom X,Y,W,H] [--for MODEL | --max-edge N --max-tokens N] [--range auto|MIN,MAX] [--background #RRGGBB] [--output NEW.png|NEW.jpg] [--overwrite] [--dataset N | --page N] [--at AXIS=N] [--channel N|NAME] [--frame N] [--component N] [--axes X,Y] [--kind mask|labels] [--stored] [--tolerant-decoding partial] [--reader ID] [--limits FILE]',
    ],
    examples: [
      'purejsimage view plan.tif',
      'purejsimage view plan.tif --zoom 2100,900,800,600',
      'purejsimage view slide.svs --for claude-opus-5-6',
      'purejsimage view scan.pdf --page 5',
    ],
    result:
      'Write plan-view.png or plan-view.jpg to the current folder, small enough that a model gets every pixel of it. Print its name, what cannot be seen in it, the formula from its pixels to pixels of the file, and the command that shows a part at full size. --for takes claude, gpt or a full model name, and newer models take larger pictures. An existing file is replaced only with --overwrite. In a PDF, --page draws any page and --dataset shows a figure.',
    about: ['inspection'],
  },
  text: {
    line: 'text FOLDER|FILE...: read PDFs and pictures as lines or words with positions',
    commands: [
      'text FOLDER|FILE|URL ... [--page N | --pages all|2-9|3,5] [--json] [--output NEW.txt|NEW.jsonl] [--check NEW.png] [--words tesseract] [--hidden-words replace] [--fonts DIR|none] [--limits FILE]',
    ],
    examples: [
      'purejsimage text reports --output words.txt',
      'purejsimage text paper.pdf --page 3 --json',
      'purejsimage text scan.pdf --page 3 --words tesseract',
    ],
    result:
      'Read the first 20 pages of one PDF or every page in a folder or list. Use --pages all to go past page 20. --page N reads one page. --json prints one line per page with file, page, pageCount, notes and doubts. Each word is [text,x,y,width,height] in view pixels. Check ~~crossed~~, [hidden words] and [? uncertain] against the picture. [x] is a chosen check box and [ ] an empty one. --check NEW.png shows marked words on up to eight sheets. Install Tesseract and use --words tesseract for pictures and scans, or --words tesseract:deu for German. --hidden-words replace reads scans again. Exit 2 means some input failed.',
  },
  cite: {
    line: 'cite FILE --find TEXT: where a PDF says it, with its row and headings, as a small picture',
    commands: [
      'cite FILE|URL --find TEXT [--near TEXT] [--page N] [--words tesseract] [--hidden-words replace] [--max-tokens N] [--for MODEL] [--fonts DIR|none] [--output NEW.png|NEW.jpg] [--overwrite] [--limits FILE]',
      'cite FILE|URL --row NAME --heading NAME [--near TEXT] [--page N], with the other options of --find',
      'cite FILE|URL --region X,Y,W,H [--page N | --dataset N] [--at AXIS=N] [--channel N|NAME] [--frame N] [--component N] [--axes X,Y] [--stored] [--tolerant-decoding partial] [--max-tokens N] [--for MODEL] [--output NEW.png|NEW.jpg] [--overwrite]',
      'cite FILE|URL --point X,Y | --measure mean|minimum|maximum [--region X,Y,W,H] [--dataset N] [--at AXIS=N] [--component N]',
      'cite FILE|URL --measure REQUEST.json [--point X,Y] | --measure PROGRAM.json [--object LABEL --column NAME]',
      'cite CITATION.json FILE|URL, with the options above that do not say where to look',
    ],
    examples: [
      'purejsimage cite report.pdf --find 0.38 --max-tokens 400',
      "purejsimage cite report.pdf --row 30 --heading 'Bits per pixel'",
      'purejsimage cite photo.jpg --region 100,200,300,150',
      'purejsimage cite map.wdf --at shift=27 --point 37,28',
      'purejsimage cite report-cite-0.38-t400.json report.pdf',
    ],
    result:
      'A search exits 0 even for no or unclear. Read found, reason and the places with their page, row and headings. Check the picture before using a value. Save the JSON citation to check it again. Use --row and --heading for an unknown value. Repeat one for a group and its row, or for two headings. For unclear, try --near. For scans use view and --region. Or use --words tesseract and check the digits. With CITATION.json, read same. Exit 0 means yes, 2 unclear and 1 no or an error. Errors leave stdout empty. For same no, only --output writes a picture.',
  },
  look: {
    line: 'look PROGRAM.json FILE NEW.png: one picture of what each step of a program made',
    commands: [
      `look PROGRAM.json FILE|URL NEW.png [--step N|NAME] [--region X,Y,W,H] [--panel-size N] ${programFlags}`,
    ],
    examples: [
      'purejsimage look cells.json slide.ndpi look.png',
      'purejsimage look cells.json slide.ndpi marks.png --step 2 --region 0,0,800,600',
    ],
    result:
      'Write one PNG with a small picture of every step, and print the place of each picture and the report. With --step or --region it shows one step at full size. Look at it before you trust the numbers.',
    about: ['inspection'],
  },
  convert: {
    line: 'convert INPUT OUTPUT: another format, size or byte limit',
    commands: [
      'convert INPUT OUTPUT [--fonts DIR|none] [--format NAME | --accept NAME,NAME] [--width W] [--height H] [--max-pixels N] [--fit inside|cover|contain|fill] [--region X,Y,W,H] [--background #RRGGBB|transparent] [--quality Q | --lossless] [--max-bytes N] [--max-base64-bytes N] [--metadata none|basic] [--color srgb|keep] [--describe] [--verify] [--tolerant-decoding partial] [--dataset N | --page N] [--axes X,Y] [--at AXIS=N] [--kind color] [--stored] [--channel N|NAME] [--component N] [--frame N] [--range auto|MIN,MAX] [--palette NAME] [--choose suggested] [--reader ID] [--limits FILE]',
      'convert INPUT OUTPUT [options] [--max-managed-bytes N] [--explain]',
    ],
    examples: [
      'purejsimage convert photo.jpg photo.webp --width 1024 --max-bytes 100000',
      'purejsimage convert screenshot.png small.jpg --max-pixels 1200000 --max-base64-bytes 400000',
    ],
    result:
      'Write one new file and print what it no longer carries. The format comes from the output name. Use --background "#ffffff" to fill transparent parts with white in any picture format. A size limit is never exceeded. Exit code 2 means a choice is needed. In a PDF, --page draws any page and --dataset takes a figure. Use inspect to list them. A scan or a figure is never enlarged. For other files, look for a suggested recipe. --describe tells what the source file holds. --verify decodes the new file again.',
  },
  run: {
    line: 'run PROGRAM.json FILE: the steps of a program, on one file, many files or a folder',
    commands: [
      `run PROGRAM.json FILE|URL [--out NAME=NEW_FILE] ${programFlags} [--region X,Y,W,H]`,
      `run PROGRAM.json FILE FILE|DIRECTORY [--out table=NEW.csv|NEW.json] [--each AXIS] ${programFlags} [--region X,Y,W,H]`,
      'run JSON FILE|URL',
      `run ${sourceFlags} --request REQUEST.json|JSON [--example]`,
      `run ${sourceFlags} --plan PLAN.json --output NEW_DIRECTORY [--embed-subset]`,
      `run ${registeredFlags} --plan PLAN.json --output NEW_DIRECTORY [--embed-subset]`,
    ],
    examples: [
      'purejsimage run cells.json slide.ndpi --out table=cells.csv --out picture=cells.webp',
      'purejsimage run cells.json plates --out table=cells.csv',
      'purejsimage run cells.json stack.ome.tif --each z --out table=cells.csv',
      `purejsimage run ${exampleInput} --plan job.json --output result --embed-subset`,
    ],
    result:
      'A program is JSON, such as {"version":1,"steps":[{"threshold":{}},{"objects":{}}]}. NAME is an output of the program, the name of a step, table or picture. Without --out the first rows are printed. Several files, a folder or --each give one table, and files that fail are listed. When the file holds several images, exit code 2 comes with the choices and a suggested program. Exit code 3 means that an expect step failed. With --request, give a file or inline JSON for the mean and first ten positions. Add above, below or order (highest, lowest or file) for places and --output NEW_DIRECTORY for CSV and plots. Set reject to spectrum and saturation to the detector limit to check all channels. Start from inspect FILE. Set roi to {"x":0,"y":0,"width":1,"height":1} for the first pixel or change the coordinates and size in pixels. For NDVI set maskClouds to true to use the scene classification band or false to skip it. For each peak use {"from":a,"to":b} or {"nearest":position} for one channel. Give both backgrounds as inclusive windows. Replace all example windows and remove --example. With --plan the command runs a measurement plan and creates a new result directory.',
    about: ['measurement', 'inspection'],
  },
  tables: {
    line: 'tables FILE|FOLDER: every table of a PDF, each value with its row, heading and doubts',
    commands: [
      'tables FILE|URL [--page N] [--row NAME] [--heading NAME] [--csv | --json] [--output NEW.csv|NEW.json] [--pictures NEW_FOLDER] [--check NEW.png] [--max-tokens N] [--for MODEL] [--max-cells N] [--words tesseract] [--hidden-words replace] [--fonts DIR|none] [--limits FILE] [--overwrite]',
      'tables FOLDER|FILE... [the same flags without --page]',
      'tables FOLDER|FILE... --names [PHRASE] [--names PHRASE] [--max-names N] [--all] [--json] [--output JOB.json]',
    ],
    examples: [
      'purejsimage tables report.pdf --page 3',
      "purejsimage tables reports --row 'Standby power' --output power.csv --pictures power",
    ],
    result:
      'Merged cells repeat in every row. ? marks a doubt explained below. --csv gives one line for each row of all files, with one column per heading. See "unit of numbers" for shared units. "sure" says no for a row with a doubt. --row and --heading keep the rows and columns with this name, by the rules of cite. Repeat them for names from the group down. Use --row alone to keep the limit beside the readings. --pictures saves each row. --check NEW.png shows uncertain cells. A folder gives CSV. --names lists common names of rows and headings, or finds each phrase in all files. --output JOB.json saves them as a job for evidence. Without a phrase it reads a sample, unless --all is given. Exit code 2 means that a file could not be read.',
  },
  [commandName]: {
    line: `${commandName} FOLDER --job JOB.json: one table of values from many files, each with a citation`,
    commands: [
      `${commandName} FOLDER|FILE... --job JOB.json --output RESULT [--check NEW.png] [--max-seconds N] [--fonts DIR|none] [--limits FILE]`,
      `${commandName} RESULT [FOLDER] --check [NEW.png]`,
    ],
    examples: [
      `purejsimage ${commandName} reports --job power.json --output result`,
      `purejsimage ${commandName} result --check`,
    ],
    result:
      'JOB.json asks for values as cite does, for example {"values":{"power":{"row":"Output power","heading":"Measured","unit":"W","max":"limit"},"limit":{"row":"Output power","heading":"Limit","unit":"W"}}}. "ask" tries questions until one has a certain answer. "each" gives a line for every row of a table: set it to the heading over the names of the rows. {"row":"Standby power","each":"value","unit":"W","max":{"heading":"Limit"}} compares each reading with its limit, even in a merged cell. "unit" converts prefixes, and "min" and "max" take a number, the name of another value or such a heading. RESULT gets table.csv, report.html, and a citation and a picture for each value. States are yes, look (found with a note), unclear, no and failed. A limit is compared only when both numbers are yes. --check NEW.png shows places for look, unclear and no. Repeat a stopped job to resume. Bare --check reopens every citation. Exit 2 calls for a person. Exit 1 means a missing value, wrong citation or error.',
  },
  copies: {
    line: 'copies FOLDER: group copies, or find every place of one picture',
    commands: [
      'copies FOLDER [--index FILE] [--sheet NEW.png] [--max-entries N]',
      'copies FOLDER --of PICTURE [--index FILE] [--sheet NEW.png] [--max-checks N] [--max-entries N]',
      'copies FILE... [the same flags]',
    ],
    examples: [
      'purejsimage copies photos --index photos.index --sheet groups.png',
      'purejsimage copies papers --of figure.png --index papers.index',
    ],
    result:
      'Print file facts, links, groups and failures. Every picture is compared with all the others. Reuse the index for this folder. A stopped run goes on from its index. Progress goes to stderr. The sheet shows the groups with their numbers and names. With --of, print places: the file, the page or figure in it, and the box. The sheet then shows PICTURE, each place turned and scaled to match, and the difference. Read notes for candidates that were not checked.',
  },
  locate: {
    line: 'locate PART WHOLE: find one picture in another',
    commands: ['locate PART WHOLE [--sheet NEW.png]'],
    examples: [
      'purejsimage locate cutout.png poster.tif',
      'purejsimage locate cutout.png poster.tif --sheet match.png',
    ],
    result:
      'Print yes, no or unclear with a reason. A match includes the corners, transform and matching regions. The sheet shows PART, the same place in WHOLE, turned and scaled to match, and the difference. For a page or a figure of a PDF, save it with convert first, or search a folder with copies FOLDER --of PART.',
  },
  compare: {
    line: 'compare OLD NEW: what changed between two folders, PDF files or pictures',
    commands: [
      'compare OLD_FOLDER NEW_FOLDER [--sheet NEW.png] [--pictures FOLDER] [--all]',
      'compare OLD.pdf NEW.pdf [--words tesseract] [--hidden-words replace] [--sheet NEW.png] [--pictures FOLDER] [--all]',
      `compare BEFORE AFTER [--fonts DIR|none] [--output NEW.png] [--sheet NEW.png] [--align auto] [--tolerance N] ${selectionFlags} [--region X,Y,W,H]`,
    ],
    examples: [
      'purejsimage compare photos-2025 photos-2026 --sheet changes.png',
      'purejsimage compare manual-1.pdf manual-2.pdf',
      'purejsimage compare before.png after.png --output difference.png',
    ],
    result:
      'For two folders or PDF files, say for each picture whether it is same, edited, other, moved, mirrored, turned, new, gone or unclear, with the box of each change, and list the values and words that changed in a PDF. --words tesseract reads the words of scans. --pictures saves the changed parts, old and new. For two pictures, print the same verdict and then the share of pixels that differ, the mean and largest difference, the similarity and up to 20 changed rectangles. The picture shows BEFORE, AFTER and the difference. The sheet shows each place large in both, or the strongest differences that were taken for noise when nothing changed. Images that differ exit 0. The selection applies to both files. A copy of another size is lined up. Use --align auto for a cropped or turned copy of the same size. Compression noise is not listed as a change. Another paper, light or contrast is named in the report and left out of the list. Use --tolerance 0 to count every difference.',
  },
  blocks: {
    line: 'blocks [NAME]: the steps for a program, or everything about one of them',
    commands: ['blocks', 'blocks NAME'],
    examples: ['purejsimage blocks', 'purejsimage blocks threshold'],
    result:
      'Print every block with its purpose, or the parameters of one block as JSON Schema with an example. A name from another tool, such as erode, finds the block that does it.',
  },
  preview: {
    line: 'preview FILE --output NEW.png: a small picture of any image or plane',
    commands: [
      `preview FILE|URL [--fonts DIR|none] --output NEW.png|NEW.jpg ${selectionFlags} [--region X,Y,W,H] [--width W] [--height H] [--palette NAME] [--range auto|MIN,MAX] [--quality Q] [--contact-sheet [--axis ID] [--count N]]`,
    ],
    examples: [
      'purejsimage preview hela-z.gsf --output surface.png',
      'purejsimage preview square.hdr --channel 35 --output band.png',
      'purejsimage preview stack.ome.tif --contact-sheet --axis z --output planes.png',
    ],
    result:
      'Fit inside 512 by 512 by default. Select axes by zero-based index. Use --input FILE in place of FILE. PNG displays are separate from native samples.',
    about: ['urls', 'inspection'],
  },
  extract: {
    line: 'extract FILE: stored samples, one with --point or many with --output NEW.npy',
    commands: [
      `extract FILE|URL --point X,Y ${selectionFlags}`,
      `extract FILE|URL --output NEW.npy [--region X,Y,W,H] ${selectionFlags}`,
    ],
    examples: [
      'purejsimage extract hela-z.gsf --point 144,81',
      'purejsimage extract square.hdr --channel 35 --region 2,3,4,5 --output band.npy',
    ],
    result:
      'Read a zero-based scalar point or write a native NumPy array and .npy.json sidecar. Use --input FILE in place of FILE.',
    about: ['urls', 'inspection'],
  },
  scan: {
    line: 'scan DIRECTORY: a list of the images in a folder',
    commands: [
      'scan DIRECTORY [--strict] [--limits LIMITS.json]',
      'scan DIRECTORY --output INVENTORY.json [--resume] [--thumbnails] [--contact-sheet OVERVIEW.png] [--width PIXELS] [--point X,Y --like RELATIVE_NAME] [--strict] [--limits LIMITS.json]',
    ],
    examples: [
      'purejsimage scan ./experiment --output inventory.json',
      'purejsimage scan ./experiment --output inventory.json --contact-sheet overview.png --resume',
    ],
    result:
      'Return an inventory or write it outside the input folder and print counts. Mixed results exit 0. Fatal errors exit 1. Use --resume with the original output names.',
    about: ['inspection'],
  },
  plan: {
    line: 'plan --input FILE --request REQUEST.json: a measurement plan, for run --plan',
    commands: [
      `plan ${sourceFlags} --request REQUEST.json`,
      `plan ${registeredFlags} --request REQUEST.json`,
    ],
    examples: [
      `purejsimage plan ${exampleInput} --request raman.json > job.json 2> diagnostic.json`,
    ],
    result:
      'On success review the region, channels, read budgets and both identity passes in job.json. On failure read diagnostic.json. The plan file will be empty.',
    about: ['readers', 'measurement'],
  },
  setup: {
    line: 'setup: tell the coding agents of a project to use the installed guide',
    commands: ['setup [--check | --remove]'],
    examples: ['purejsimage setup', 'purejsimage setup --check'],
    result:
      'Add one line to AGENTS.md and CLAUDE.md in the current folder, between two comments. Without either file, create AGENTS.md. A second run changes nothing. --check changes no file and exits 1 when the line is missing or old. --remove takes the line out again.',
  },
  verify: {
    line: 'verify --bundle DIRECTORY: check the files of a finished measurement plan',
    commands: [
      'verify --bundle DIRECTORY --mode integrity|subset',
      `verify --bundle DIRECTORY --mode original ${registeredFlags}`,
      `verify --bundle DIRECTORY --mode original ${sourceFlags}`,
    ],
    examples: [
      'purejsimage verify --bundle result --mode integrity',
      'purejsimage verify --bundle result --mode subset',
      `purejsimage verify --bundle result --mode original ${exampleInput}`,
    ],
    result:
      'Check saved files, recompute embedded samples or compare with the original acquisition. The result says verified: true or false. False exits 1.',
    about: ['readers', 'measurement'],
  },
} as const satisfies Record<string, Usage>
export type Command = keyof typeof usage

export const usageOf = (command: Command): Usage => usage[command]

export const isCommand = (name: string): name is Command => Object.hasOwn(usage, name)

/** The command that was asked for. */
export function commandOf(name = ''): Command {
  if (isCommand(name)) return name
  const names = Object.keys(usage)
  if (!name || name.startsWith('-'))
    throw invalidInput(`Choose ${names.slice(0, -1).join(', ')} or ${names.at(-1)}. Use --help.`)
  const known = nearest(name, names)
  throw invalidInput(
    `Unknown command "${name}". ${known ? `Did you mean ${known}?` : `Commands: ${names.join(', ')}.`}`,
  )
}

export const programFirst =
  'Put the program first: purejsimage run PROGRAM.json FILE --out NAME=FILE.'

/** `run` has two forms. A measurement plan has only flags, and a program comes before them. */
export function runsProgram(args: readonly string[]): boolean {
  if (!args[0]?.startsWith('-')) return true
  if (args.some((flag) => /^--(?:out|each)(?:=|$)/u.test(flag))) throw invalidInput(programFirst)
  return false
}

/** Flags in the help of a command. */
export const flagsOf = (command: Command) => [
  ...new Set(
    usage[command].commands.flatMap((text) =>
      Array.from(text.matchAll(/--([a-z][a-z0-9-]*)/gu), ([, name = '']) => name),
    ),
  ),
]

const output =
  'text --json prints one JSON line per page. Other commands except tables print one JSON result on stdout. If a command fails, its error is JSON on stderr. For a file that text cannot read, it prints a sentence on stderr, or a JSON line with --json, and exits with 2.'
const exitCodes = {
  success: 0,
  errorOrMismatch: 1,
  inspectionNeedsAttention: 2,
  choiceNeeded: 2,
  expectFailed: 3,
  cancelled: 130,
}

/** `purejsimage --help`: one line for each command. */
export const commandList = () => ({
  schemaVersion: 1,
  commands: Object.values(usage).map(({ line }) => line),
  help: 'Use purejsimage COMMAND --help for the flags and examples of one command, and --version for the version. See purejsimage convert --help for file and memory limits.',
  output,
  exitCodes,
})

/** `purejsimage COMMAND --help`. */
export function commandHelp(command: Command) {
  const { commands, examples, result, about = [] } = usageOf(command)
  return {
    schemaVersion: 1,
    commands,
    examples,
    result,
    ...(command === 'convert' && {
      memory:
        'Use --max-managed-bytes N for library buffers per call. The CLI already writes to a file sink. Add --explain to plan without writing. Run without --explain only if plan.managedMemory.status is fits. For over or unknown, report requiredBytes or reason and ask. On refusal with error.details.bytesWritten of 0, retry once if error.details.alternatives offers sameOutput true within budget. Otherwise stop, report required or the error and ask. Never reduce quality or dimensions without consent.',
      limits:
        'Use --limits FILE for input checks such as {"maxPixels":24000000}. --max-bytes caps the output file. Neither sets a process memory limit.',
    }),
    ...(about.includes('urls')
      ? {
          inputs:
            'Inspect, preview and extract accept HTTP and HTTPS URLs with byte range support. Download companion files and their primary file together for local inspection.',
        }
      : {}),
    ...(about.includes('readers')
      ? {
          readers:
            'Inspect uses automatic detection. Use --reader with --input for a measurement profile. Open an ENVI .hdr beside its data file or Sentinel-2 MTD_MSIL2A.xml with its SAFE companions.',
        }
      : {}),
    ...(about.includes('measurement')
      ? {
          limits:
            'Use --limits for a JSON object of positive integers. A measurement plan and original replay restore the saved limits. To change them, plan again.',
          defaults: resolveMeasurementLimits(undefined),
        }
      : {}),
    ...(about.includes('inspection') ? { inspectionDefaults: inspectionLimits(undefined) } : {}),
    output,
    exitCodes,
  }
}
