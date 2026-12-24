import type { Area } from '../engine/types.ts'

export interface Span {
  readonly from: number
  readonly to: number
}
type Tall = Pick<Area, 'y' | 'height'>

export const rightOf = ({ x, width }: Pick<Area, 'x' | 'width'>) => x + width
export const bottomOf = ({ y, height }: Tall) => y + height
export const middleX = ({ x, width }: Pick<Area, 'x' | 'width'>) => x + width / 2
export const middleY = ({ y, height }: Tall) => y + height / 2
export const middleOf = ({ from, to }: Span) => (from + to) / 2
export const spanOf = (area: Area): Span => ({ from: area.x, to: rightOf(area) })
/** Length that two spans share. Negative for a gap between them. */
export const shared = (a: Span, b: Span) => Math.min(a.to, b.to) - Math.max(a.from, b.from)
export const holdsX = ({ from, to }: Span, x: number) => x >= from && x < to

/** The value below which a share of all values lies. */
export const ranked = (values: readonly number[], share: number) =>
  [...values].sort((a, b) => a - b)[Math.floor(share * (values.length - 1))]
export const median = (values: readonly number[]) =>
  [...values].sort((a, b) => a - b)[values.length >> 1]
