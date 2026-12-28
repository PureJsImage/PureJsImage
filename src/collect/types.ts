import type {
  Citation,
  CitedPicture,
  CiteOptions,
  PictureChoice,
  PictureOptions,
} from '../cite/types.ts'

/** One question, with the words of `cite`. */
export interface Ask
  extends PictureChoice,
    Pick<
      CiteOptions,
      'row' | 'heading' | 'find' | 'near' | 'region' | 'point' | 'measure' | 'object' | 'column'
    > {
  /**
   * One line for each row or object, and not one for the file.
   *
   * - The heading over the names of the rows, such as `"Fan"`: every value below `heading`.
   * - `"row"`: the same for a table whose names have no heading.
   * - `"value"`: every value whose row has the names of `row` and whose column has those of
   *   `heading`, such as one test at three loads for four units. Without `heading`, these are all
   *   numbers of the row, except the ones under the headings of `min` and `max`.
   * - `"place"`: matching and invalid places of a peak ratio with above or below.
   * - `"object"`: every object in the table of the program in `measure`.
   */
  readonly each?: string
}

/** A limit in the row of the value, which can be a cell over several rows. Use with `each` for a PDF table. */
export interface LimitInRow {
  readonly heading: string | readonly string[]
}

/** A value that a table needs from each file. */
export interface JobValue extends Ask {
  /**
   * Several questions in place of one, for reports that name the same thing in other words. The first
   * one with a certain answer counts. `each` beside this list holds for all questions without one of
   * their own.
   */
  readonly ask?: readonly Ask[]
  /** The unit of the number in the table. `"1"` is a number without a unit. */
  readonly unit?: string
  /**
   * The smallest number that is allowed, the name of another value, or a heading of the same row.
   * Write a whole number beyond 2^53 as a text, such as `"9007199254740993"`, or JSON rounds it.
   */
  readonly min?: number | string | LimitInRow
  /** The largest number that is allowed, in the same ways. */
  readonly max?: number | string | LimitInRow
}

/** The questions for each file. It is plain JSON. */
export interface Job {
  readonly values: Readonly<Record<string, JobValue>>
}

/**
 * - `yes`: found, and nothing about it is in doubt.
 * - `look`: found, with a note. A person must look at the picture.
 * - `unclear`: several places fit, or something is drawn or crossed out there.
 * - `no`: the file does not say it.
 * - `failed`: the file or the question could not be read. `notes` says why.
 */
export type State = 'yes' | 'look' | 'unclear' | 'no' | 'failed'

/** One line of the table. */
export interface Line {
  /** The file, by its name in the folder. */
  readonly file: string
  /** The name of the value in the job. Left out when all values of a file have the same answer: it failed, or it is a scan. */
  readonly name?: string
  /** The row or the object that it belongs to, for a value with `each`. */
  readonly item?: string
  readonly state: State
  /** The number in the unit of the job, or the words when no number was asked for. */
  readonly value?: number | string
  readonly unit?: string
  /** The unit of the number in the file, before it was converted. */
  readonly fileUnit?: string
  readonly min?: number | string
  readonly max?: number | string
  /** Whether the value keeps to `min` and `max`. Left out when one of them is not certain. */
  readonly within?: 'yes' | 'no'
  /** The words of the file. */
  readonly text?: string
  readonly page?: number
  /** The names of the row and the column in the file. */
  readonly row?: string
  readonly heading?: string
  /** Which question of `ask` found it, from 1. */
  readonly question?: number
  /** What a person must know. */
  readonly notes: readonly string[]
}

export interface Answer extends Line {
  /** All the spectra of one question, on the first matching line. */
  readonly spectraCsv?: string
  /** The place of the value. The others are the places of its unit and limits. An unclear value has all places. */
  readonly citations: readonly Citation[]
  readonly picture?: CitedPicture
}

/** All lines of one file. */
export interface FileAnswers {
  readonly file: string
  /** Left out when the file could not be read. */
  readonly bytes?: number
  readonly sha256?: string
  readonly lines: readonly Answer[]
}

export interface CollectOptions extends Pick<PictureOptions, 'limits' | 'fonts' | 'signal'> {
  /** What a file may take, in seconds. The default is 300. The rest of its values then fails. */
  readonly maxSeconds?: number
}
