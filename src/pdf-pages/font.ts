import type { Dict, Stream } from '../readers/pdf/syntax.ts'
import type { Outline } from '../text/outlines.ts'

/** A glyph of a Type 3 font is a small content stream with its own resources. */
export interface Type3Procedure {
  readonly content: Stream
  readonly resources: Dict | undefined
  /** From glyph units to text units. */
  readonly matrix: readonly [number, number, number, number, number, number]
}

export interface PageGlyph {
  /** The character code in the string, and how many bytes it takes. Word spacing applies to the single byte 32. */
  readonly code: number
  readonly bytes: number
  /** A replacement or uncertain mapping for this glyph only. */
  readonly issue?: string
  readonly unknown?: boolean
  /** The advance in text units, where 1 is the font size. */
  readonly width: number
  /** Where vertical writing starts, in text units. */
  readonly origin?: readonly [x: number, y: number]
  /** The characters it stands for, if the file says so. */
  readonly text?: string
  /** The shape in text units, y up. The same glyph always has the same object, so it can be a key. */
  readonly outline?: Outline
  readonly procedure?: Type3Procedure
}

/** One font of the resources of a page. */
export interface PageFont {
  readonly label?: string
  /** Height of the font box in em units. */
  readonly height?: number
  readonly ascent?: number
  readonly descent?: number
  readonly missingMap?: boolean
  /** The glyphs of one shown string, in order. */
  glyphs(text: Uint8Array): readonly PageGlyph[]
  /** The name of the font that the file does not contain, or that is damaged. */
  readonly substitute?: string
  readonly vertical?: boolean
}

export interface PageFontOptions {
  /** Font files of the caller by name, for fonts that the file does not contain. */
  readonly fonts?: Readonly<Record<string, Uint8Array>>
  readonly signal?: AbortSignal
}
