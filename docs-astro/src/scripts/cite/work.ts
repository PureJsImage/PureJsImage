// The worker side of the citation page. The library reads the file again for each answer, so nothing
// but the file has to stay in memory.
import type {
  Citation,
  CiteAnswer,
  CitedPicture,
  PictureChoice,
  ReopenedCitation,
} from '../../../../src/cite/types.ts'
import type { Area } from '../app/protocol.ts'
import { blobOf } from '../pictures/work.ts'

export interface Budget {
  readonly for: string
  readonly maxTokens: number
}
export interface ShownPicture
  extends Pick<CitedPicture, 'width' | 'height' | 'tokens' | 'shows' | 'mimeType' | 'place'> {
  readonly blob: Blob
}
/** Words to find, or the names of a row and of a column to read the value from. */
export type Search = { readonly near?: string; readonly page?: number } & (
  | { readonly find: string }
  | { readonly row?: string; readonly heading?: string }
)
export type Question =
  | Search
  | {
      /** A part of the page or picture, from 0 to 1. */
      readonly part: Area
      readonly picture: PictureChoice
      /** The grid of that page, when a citation told it already. */
      readonly size?: Citation['size']
    }
type Call<A, G> = { ask: A; give: G; part: never }
type Plain<T> = Omit<T, 'picture'> & { readonly picture?: ShownPicture }
export interface CiteCalls {
  citeMake: Call<
    { readonly file: File; readonly question: Question; readonly budget: Budget },
    Plain<CiteAnswer> & {
      /** The notes about the value. The others only say that the picture shows other letters. */
      readonly doubts: readonly string[]
    }
  >
  citeCheck: Call<
    { readonly file: File; readonly citation: Citation; readonly budget: Budget },
    Plain<ReopenedCitation>
  >
  /** All of a picture that is no PDF page. */
  citeSheet: Call<
    { readonly file: File; readonly picture: PictureChoice; readonly range?: Citation['range'] },
    {
      readonly bitmap: ImageBitmap
      readonly width: number
      readonly height: number
      /** The file stores the picture mirrored, as in some maps, and regions count as it is stored. */
      readonly flipX: boolean
      readonly flipY: boolean
    }
  >
}

/** Longest side of the whole picture on the page. The picture for the model has the full detail. */
const sheetEdge = 3000

const library = () => import('../../../../src/cite/index.ts')

/** Functions cannot travel to the page. */
const shown = ({
  bytes,
  toFile: _to,
  fromFile: _from,
  position: _rows,
  ...rest
}: CitedPicture) => ({
  ...rest,
  blob: blobOf({ bytes, mimeType: rest.mimeType }),
})
const plain = <T extends { readonly picture?: CitedPicture }>({ picture, ...rest }: T) => ({
  ...rest,
  ...(picture ? { picture: shown(picture) } : {}),
})

async function sizeOf(file: File, picture: PictureChoice, signal: AbortSignal) {
  const { cite } = await library()
  const { citations } = await cite({ ...picture, file }, { signal, maxTokens: 64 })
  const [whole] = citations
  if (!whole) throw new Error('This picture cannot be cited.')
  return whole.size
}

export const citeAnswers = {
  async citeMake({ file, question, budget }: CiteCalls['citeMake']['ask'], signal: AbortSignal) {
    const { cite } = await library()
    const { isAboutPicture } = await import('../../../../src/cite/notes.ts')
    const told = (answer: CiteAnswer) => ({
      ...plain(answer),
      doubts: answer.citations[0]?.notes.filter((note) => !isAboutPicture(note)) ?? [],
    })
    if (!('part' in question)) return told(await cite(file, { ...question, ...budget, signal }))
    const { part, picture } = question
    const { width, height } = question.size ?? (await sizeOf(file, picture, signal))
    const region = {
      x: part.x * width,
      y: part.y * height,
      width: part.width * width,
      height: part.height * height,
    }
    return told(await cite({ ...picture, file }, { region, ...budget, signal }))
  },
  async citeCheck({ file, citation, budget }: CiteCalls['citeCheck']['ask'], signal: AbortSignal) {
    const { openCitation } = await library()
    return plain(await openCitation(citation, { file, ...budget, signal }))
  },
  async citeSheet({ file, picture, range }: CiteCalls['citeSheet']['ask'], signal: AbortSignal) {
    const { openView } = await import('purejsimage/browser')
    const view = await openView(
      { ...picture, file },
      { maxEdge: sheetEdge, maxTokens: 65_536, signal, ...(range ? { range } : {}) },
    )
    try {
      const { overview, width, height } = view
      if (overview.position.length > 1)
        throw new Error(
          'This picture is too long to show as a whole. The picture for the model still shows the part.',
        )
      const first = overview.toFile(0, 0)
      const last = overview.toFile(overview.width - 1, overview.height - 1)
      return {
        bitmap: blobOf(overview),
        width,
        height,
        flipX: first.x > last.x,
        flipY: first.y > last.y,
      }
    } finally {
      await view.close()
    }
  },
}
