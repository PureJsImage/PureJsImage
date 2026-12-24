import type { Outline } from '../../text/outlines.ts'

export interface Program {
  readonly count: number
  readonly height?: number
  readonly encoding?: readonly string[]
  readonly post?: ReadonlyMap<string, number>
  readonly names?: ReadonlyMap<string, number>
  readonly cids?: Uint16Array
  unicodeId?(code: number): number
  /** Named says that the PDF gives this code a glyph name of its own. */
  lookup?(code: number, name: string, character: string, symbolic: boolean, named?: boolean): number
  draw(id: number): { outline: Outline; width: number }
}
