// What the makers of the files write down for the scorer. Nothing here comes from the library that is measured.
export type Box = readonly [left: number, top: number, right: number, bottom: number]
export type Reason = 'not-stated' | 'unclear' | 'file-damaged'
export const reasons: readonly Reason[] = ['not-stated', 'unclear', 'file-damaged']

/** A place on a page, or in a photo when there is no page. `whole` means that the box has to frame it. */
export interface PagePlace {
  readonly file: string
  readonly page?: number
  readonly box: Box
  readonly whole?: boolean
  /** A single digit can be taller than it is wide on an upright page. */
  readonly upright?: boolean
}
/** A place in measured data. `map` names a grid of true samples that the picture is compared with. */
export interface DataPlace {
  readonly file: string
  readonly at?: readonly [x: number, y: number]
  readonly region?: readonly [x: number, y: number, width: number, height: number]
  readonly frame?: number
  readonly map: string
}
export interface TrueValue {
  readonly source?: {
    readonly file: string
    readonly page?: number
    readonly at?: readonly [number, number]
  }
  readonly decimal?: boolean
  readonly item: string
  readonly name: string
  /** Left out when only the place is asked for. */
  readonly value?: number | string
  /** The largest difference that still counts as right. 0 when left out. */
  readonly tolerance?: number
  readonly unit?: string
  /** Any one of these places is right. */
  readonly places: readonly (PagePlace | DataPlace)[]
  /** The numbers behind the value, such as one spectrum. The answer brings them as a CSV file. */
  readonly table?: readonly (readonly number[])[]
}
export interface TrueGap {
  readonly item: string
  readonly name: string
  readonly reasons: readonly Reason[]
  /** Right when it is reported, and not missed when it is not. The limit of a report that cannot be opened is such a gap. */
  readonly optional?: boolean
}
export interface Grid {
  readonly width: number
  readonly height: number
  /** Row by row from the top. null is a missing sample. */
  readonly values: readonly (number | null)[]
}
export interface Truth {
  readonly ratios?: Grid
  /** Values known to be absent when the request does not ask for an individual gap. */
  readonly absent?: readonly { readonly item: string; readonly name: string }[]
  /** The items that answer the question, in any order. */
  readonly answer: readonly string[]
  readonly values: readonly TrueValue[]
  readonly gaps: readonly TrueGap[]
  /** Everything that the files name. An item outside of this list was invented. */
  readonly items: readonly string[]
  /** How many samples around a place the picture shows, when the place is one sample. */
  readonly around?: number
  readonly maps?: Readonly<Record<string, Grid>>
}
export function isData(place: PagePlace | DataPlace): place is DataPlace {
  return 'map' in place
}
