import { selection } from '../copies/address.ts'
import { invalidInput } from '../errors.ts'
import { checkKeys } from '../input-keys.ts'
import { isRecord, normalizeOperationJsonObject } from '../json-value.ts'
import { choices } from '../picture.ts'
import type { CropOptions } from '../pipeline.ts'
import type { Program } from '../programs/types.ts'
import type { Point } from '../view/positions.ts'
import type { CitedStatistic, CitedTable, CitedValue, CiteOptions, PictureChoice } from './types.ts'

/** A calculation of a person has a few steps. More of them only cost time. */
const mostSteps = 32
const mostProgram = 2 ** 16

/** What to calculate. It comes from the options of `cite` or from a citation. */
export type Recipe =
  | { readonly by: 'sample'; readonly choice: PictureChoice; readonly point: Point }
  | {
      readonly by: 'statistic'
      readonly choice: PictureChoice
      readonly kind: CitedStatistic['kind']
      readonly region: CropOptions | undefined
    }
  | { readonly by: 'request'; readonly request: unknown; readonly point: Point | undefined }
  | ({ readonly by: 'program'; readonly choice: PictureChoice } & Pick<
      CitedTable,
      'program' | 'object' | 'column'
    >)

/** Steps of a program and of the programs inside of it. */
function stepsIn(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + stepsIn(item), 0)
  if (!isRecord(value)) return 0
  const own = Array.isArray(value.steps) ? value.steps.length : 0
  return Object.values(value).reduce((sum: number, item) => sum + stepsIn(item), own)
}

const namesFile = (value: unknown): boolean =>
  Array.isArray(value)
    ? value.some(namesFile)
    : isRecord(value) &&
      ((value.file !== undefined && value.file !== 'source') ||
        Object.values(value).some(namesFile))

const isProgram = (value: object): value is Program =>
  'steps' in value && Array.isArray(value.steps) && 'version' in value && value.version === 1

/**
 * Check the shape and the size of a program. Running it checks the steps. The picture that it opens
 * is in the citation, so it cannot name another one.
 */
export function checkedProgram(given: { readonly [name: string]: unknown }) {
  checkKeys(given, ['version', 'open', 'steps'], 'citation program field')
  const { version, open, steps } = given
  const fail = (why: string) => invalidInput(`This program cannot be cited, because ${why}.`)
  if (open !== undefined && !isRecord(open)) throw fail('"open" must be an object')
  const program = normalizeOperationJsonObject({ version, ...(open ? { open } : {}), steps })
  if (!isProgram(program)) throw fail('it needs "version": 1 and a list of "steps"')
  if (namesFile(program)) throw fail('it reads another file, and a citation is about one file')
  if (stepsIn(program) > mostSteps || JSON.stringify(program).length > mostProgram)
    throw fail(`it has more than ${mostSteps} steps or ${mostProgram} letters`)
  const twice = isRecord(open)
    ? choices.find(
        (name) => open[name] !== undefined && !(name === 'kind' && open.kind !== 'color'),
      )
    : undefined
  if (twice) throw fail(`it opens "${twice}", which belongs in "picture"`)
  return program
}

function pointOf(value: unknown): Point | undefined {
  if (value === undefined) return
  const { x, y } = isRecord(value) ? value : {}
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    ![x, y].every(Number.isSafeInteger) ||
    x < 0 ||
    y < 0
  )
    throw invalidInput('Set "point" to { x, y }, the whole numbers of one pixel.')
  return { x, y }
}

/** Check what is asked for before the file is read. */
export function recipeOf(
  { find, point: at, measure, object, column }: CiteOptions,
  choice: PictureChoice,
  region: CropOptions | undefined,
): Recipe {
  const point = pointOf(at)
  const [chosen] = Object.keys(choice)
  const isTable = isRecord(measure) && !('operation' in measure)
  if (!isTable && (object !== undefined || column !== undefined))
    throw invalidInput(
      '"object" and "column" choose from the table of a program. Set "measure" to one.',
    )
  if (find !== undefined)
    throw invalidInput(
      `Set "find" or "${point ? 'point' : 'measure'}", not both. The words of a PDF give their own number.`,
    )
  if (point && region) throw invalidInput('Set "point" or "region", not both.')
  if (measure === undefined) {
    if (!point) throw invalidInput('Set "point" or "measure" for a number.')
    return { by: 'sample', choice, point }
  }
  if (measure === 'mean' || measure === 'minimum' || measure === 'maximum') {
    if (point)
      throw invalidInput(`One pixel has no ${measure}. Set "region", or leave out "measure".`)
    return { by: 'statistic', choice, kind: measure, region }
  }
  if (!isRecord(measure))
    throw invalidInput(
      'Set "measure" to "mean", "minimum" or "maximum", to a measurement request, or to a program.',
    )
  if (region)
    throw invalidInput(
      isTable
        ? '"measure" says already where to look. Leave out "region", and start its steps with a region.'
        : '"measure" says already where to look. Leave out "region", and set its "roi".',
    )
  if (!isTable) {
    if (chosen) throw invalidInput(`A measurement chooses its own planes. Leave out "${chosen}".`)
    return { by: 'request', request: measure, point }
  }
  if (point) throw invalidInput('A program has no "point". Set "object" and "column".')
  const { toJSON } = measure
  const given: unknown = typeof toJSON === 'function' ? toJSON.call(measure) : measure
  const { open, library: _library, outputs: _outputs, ...recipe } = isRecord(given) ? given : {}
  const { kind, reader, level, region: part, ...picture } = isRecord(open) ? open : {}
  const [first] = Object.keys(picture)
  if (chosen && first)
    throw invalidInput(
      `The program sets "${first}" and the options set "${chosen}". Choose in one place.`,
    )
  const color = kind === 'color' ? { kind } : {}
  const own = { ...(kind === 'color' ? {} : { kind }), reader, level, region: part }
  const kept = Object.entries(own).filter(([, value]) => value !== undefined)
  return {
    by: 'program',
    choice: chosen ? choice : selection({ ...picture, ...color }),
    program: checkedProgram({
      ...recipe,
      ...(kept.length ? { open: Object.fromEntries(kept) } : {}),
    }),
    ...(object === undefined ? {} : { object }),
    ...(column === undefined ? {} : { column }),
  }
}

/** The calculation of a citation, or why it has none. */
export function recipeFrom(
  value: CitedValue,
  choice: PictureChoice,
  place: CropOptions,
): Recipe | string {
  if (value.kind === 'words')
    return '"kind" is "words" in the citation, and only a page of a PDF has words.'
  if (value.kind === 'sample')
    return place.width === 1 && place.height === 1
      ? { by: 'sample', choice, point: place }
      : '"kind" is "sample" in the citation, and its place has more than one pixel.'
  if (value.kind === 'table') {
    const { program, object, column } = value
    return {
      by: 'program',
      choice,
      program,
      ...(object === undefined ? {} : { object }),
      ...(column === undefined ? {} : { column }),
    }
  }
  if ('request' in value) return { by: 'request', request: value.request, point: undefined }
  return { by: 'statistic', choice, kind: value.kind, region: place }
}
