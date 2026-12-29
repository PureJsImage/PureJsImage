import type { ConvertRecipe } from '../convert/recipe.ts'
import type { ConvertFacts, ConvertOptions, ConvertPlan, ConvertResult } from '../convert/types.ts'
import type { Inspection, InspectionLimits, InspectionOptions } from '../inspect/types.ts'
import type { PageFontOptions } from '../pdf-pages/font.ts'
import type { PdfPages } from '../pdf-pages/index.ts'
import type { WordOptions } from '../pdf-pages/page-reader.ts'
import type { DrawnPage } from '../picture.ts'
import type { OpenInput } from '../view/open-file.ts'

/**
 * Where a command reads and writes. The command line uses the disk and URLs. `purejsimage/command`
 * uses the files of another shell. `File` is what `open` makes of a path that was typed.
 */
export interface CommandHost<File> {
  /** How an answer writes the next command. */
  readonly program: string
  /** The last part of a path or URL. */
  nameOf(path: string): string
  open(path: string, signal: AbortSignal): Promise<File>
  /** The limits for a command. `path` is the value of `--limits`. */
  limits(path: string | undefined, signal: AbortSignal): Promise<InspectionLimits | undefined>
  /** Tell if a file without `--page` can be a PDF. A PDF with one page is then drawn. */
  isPdf(file: File): boolean
  inspect(file: File, options: InspectionOptions): Promise<Inspection>
  /** The fonts for letters that a PDF omits. `choice` is the value of `--fonts`. */
  fonts(choice?: string): Promise<Pick<PageFontOptions, 'fonts'>>
  /** What to do about a scan, for a note. */
  readonly scanHint: string
  /** What reads pages without stored words, from the values of `--words` and `--hidden-words`. */
  words(choice?: string, hidden?: string): Promise<WordOptions>
  /** `fonts` is the value of `--fonts`. */
  pages(
    file: File,
    options: InspectionOptions,
    fonts?: string,
    reading?: WordOptions,
  ): Promise<PdfPages>
  viewed(file: File | DrawnPage): Omit<OpenInput, 'select'>
  convert(
    file: File | DrawnPage,
    recipe: ConvertRecipe,
    options: ConvertOptions,
  ): Promise<ConvertResult>
  /** The Node command line can plan a conversion to a file. */
  explainConvert?(
    file: File,
    recipe: ConvertRecipe,
    options: ConvertOptions & { maxManagedBytes?: number; destination?: 'sink' },
  ): Promise<ConvertPlan>
  /** Write the result to a sink as it is made. */
  convertTo(
    output: string,
    file: File | DrawnPage,
    recipe: ConvertRecipe,
    options: ConvertOptions & { maxManagedBytes?: number },
  ): Promise<ConvertFacts>
  /** Check named inputs now and companions as the reader discovers them. */
  protect(
    outputs: readonly string[],
    inputs: readonly (string | undefined)[],
  ): Promise<CommandHost<File>>
  /** What is at this path already: nothing, a file with these bytes, or something else. */
  present(path: string, data?: Uint8Array): Promise<'nothing' | 'same' | 'other'>
  /** Write a new file. With `replace` there is one, and the caller has checked it. */
  write(path: string, data: Uint8Array, replace: boolean, signal: AbortSignal): Promise<void>
}
