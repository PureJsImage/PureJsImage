import type { File } from '../readers/pdf/file.ts'
import type { Matrix } from '../readers/pdf/pages.ts'
import type { Area } from '../readers/pdf/pixels.ts'
import type { Dict, Stream, Value } from '../readers/pdf/syntax.ts'
import type { Row } from './field-text.ts'
import type { PageFont } from './font.ts'
import type { Edges, Room } from './path.ts'
import type { State } from './state.ts'
import type { TextReader } from './text.ts'

interface Page {
  file: File
  root: Dict
  node: Dict
  res: Dict
  matrix: Matrix
  room: Room
  region: Area
  reader: TextReader | undefined
  visible(v: Value | undefined): boolean
  note(kind: string, box?: Edges): void
  add(state: State, shape: Edges, stroke?: boolean): void
  font(v: Value | undefined): Promise<PageFont | undefined>
  show(state: State, rows: Row[]): Promise<void>
  detail(action: () => Promise<void>, skipped: () => void): Promise<void>
  saved(obj: Stream, state: State, keep?: (actual: string) => boolean): Promise<void>
}
export interface Annotation {
  page: Page
  d: Dict
  type: string
  state: State
  box: Edges
  x: number
  y: number
  w: number
  h: number
  warn(message: string): void
}
