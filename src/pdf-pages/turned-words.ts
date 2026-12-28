import { type Turn, uprightSize } from '../cite/turn.ts'
import type { Gray } from './marks.ts'
import type { ReadWord } from './page-reader.ts'

const leftward = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u
/** Letters that keep upright in a line from top to bottom. */
const ideographs = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/u

/**
 * How most words of a page have to be turned to be upright. A wide table often stands sideways, and a
 * sheet can lie upside down in the scanner. The order of the words shows where a line starts.
 */
export function turnOf(words: readonly ReadWord[]): Turn {
  let tall = 0
  let wide = 0
  for (const { text, width, height } of words) {
    if (text.length < 3 || ideographs.test(text)) continue
    if (height > width && height <= width * text.length * 2) tall++
    else wide++
  }
  const sideways = tall > wide
  let forward = 0
  let backward = 0
  for (const [i, word] of words.entries()) {
    const next = words[i + 1]
    if (!next || !/[\p{L}\p{N}]/u.test(word.text) || !/[\p{L}\p{N}]/u.test(next.text)) continue
    if (leftward.test(word.text) || leftward.test(next.text)) continue
    const across = next.x + next.width / 2 - word.x - word.width / 2
    const down = next.y + next.height / 2 - word.y - word.height / 2
    const [along, aside, line] = sideways
      ? [down, across, Math.min(word.width, next.width)]
      : [across, down, Math.min(word.height, next.height)]
    if (Math.abs(aside) > line / 2) continue
    if (along < 0) backward++
    else forward++
  }
  if (sideways) return forward > backward ? 270 : 90
  // A function can give its words in any order, so this needs more than chance.
  return backward > 4 && backward > 3 * forward ? 180 : 0
}

/** The picture with its words upright. */
export function turnGray({ data, width, height }: Gray, turn: Turn): Gray {
  if (!turn) return { data, width, height }
  const size = uprightSize({ width, height }, turn)
  const turned = new Uint8Array(data.length)
  const [first, right, down] =
    turn === 90
      ? [height - 1, height, -1]
      : turn === 180
        ? [data.length - 1, -1, -width]
        : [data.length - height, -height, 1]
  for (let y = 0, from = 0; y < height; y++)
    for (let x = 0, to = first + y * down; x < width; x++, from++, to += right)
      turned[to] = data[from] ?? 0
  return { ...size, data: turned }
}
