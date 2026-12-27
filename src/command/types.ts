import type { AbortOptions } from '../abort.ts'
import type { InspectionLimits } from '../inspect/types.ts'
import type { PageFontOptions } from '../pdf-pages/font.ts'
import type { ReadWords } from '../pdf-pages/page-reader.ts'

/** The files that a shell gives to a command. Paths come as they were typed. */
export interface CommandFiles {
  /** Nothing when there is no file. Follow links as the shell does. */
  stat(path: string): Promise<
    | {
        readonly bytes: number
        readonly folder: boolean
        /** Same for all names of one file, if known. */
        readonly id?: string
      }
    | undefined
  >
  read(path: string): Promise<Uint8Array>
  /** The names in a folder. */
  list(path: string): Promise<readonly string[]>
  /** Write a whole file. With exclusive, fail if the name is taken when you create the file. */
  write(path: string, data: Uint8Array, options?: { readonly exclusive: boolean }): Promise<void>
}

export interface CommandLimits extends InspectionLimits {
  /** Largest file that a command writes. Default 64 MiB. */
  readonly maxOutputBytes?: number
}

export interface CommandOptions extends AbortOptions, Pick<PageFontOptions, 'fonts'> {
  /** What was piped into the command, for the file name `-`. */
  readonly stdin?: Uint8Array
  /** The person who runs the shell chooses these. A command cannot change them. */
  readonly limits?: CommandLimits
  /** Reads the words of PDF pages that have none stored, for `text` and `cite`. */
  readonly words?: ReadWords | undefined
}

export interface CommandAnswer {
  /** Text, or the bytes of a file that was written to `-`. */
  readonly stdout: string | Uint8Array
  readonly stderr: string
  /**
   * 0 done, 1 error, 2 the file leaves a choice open, 130 cancelled. When `cite` opens a citation
   * again, 1 also means that the place shows something else, and 2 that this is not clear.
   */
  readonly exitCode: number
}
