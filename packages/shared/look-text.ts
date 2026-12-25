import type { Inspection, ViewPicture } from 'purejsimage/browser'
import type { Area } from './look-request.ts'

/**
 * Names and words come from the file. Keep them on one line, without characters that hide text. Half
 * of a character pair makes a request to a model invalid, so it is replaced after cutting.
 */
export const clean = (text: string, most = 200) => {
  const plain = text
    .replace(/\p{Cf}+/gu, '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .trim()
  const short = plain.length > most ? `${plain.slice(0, most).trimEnd()}...` : plain
  return short.replace(/\p{Cs}/gu, '\uFFFD')
}

/** Text of the file inside a sentence of the tool. It cannot end its own quotes. */
export const quoted = (text: string, most: number) =>
  `"${clean(text, most).replace(/["\u201C-\u201F\u2033\u2036\uFF02]/gu, "'")}"`

/** A real unit is short. A file can hold a whole sentence there. */
const unitText = (unit: string) => (unit.length > 16 ? quoted(unit, 40) : clean(unit))

export const count = (value: number) => value.toLocaleString('en-US')
export const listed = (area: Area) => `[${area.x}, ${area.y}, ${area.width}, ${area.height}]`

const encoder = new TextEncoder()
/** An answer stays below 4 kB. */
const mostBytes = 4000
const cutShort = '(The answer was cut here.)'

/** Join lines, the important ones first. What does not fit is left out with a note. */
export function answerText(lines: readonly (string | undefined | false)[]) {
  let text = ''
  let left = mostBytes - cutShort.length - 1
  for (const line of lines) {
    if (!line) continue
    const next = `${text ? '\n' : ''}${clean(line, 1500)}`
    const { length } = encoder.encode(next)
    if (length > left) return `${text}\n${cutShort}`
    left -= length
    text += next
  }
  return text
}

/** Messages of the library name its options. Name the fields of this tool instead. */
export const inFields = (message: string) =>
  message
    .replace(/"at", such as \{ "([\w-]+)": (\d+) \}/gu, '"plane", such as "$1=$2"')
    .replace(/"at\.([\w-]+)"/gu, '"$1=N" in "plane"')
    .replace(/\b(with|Set) "(frame|channel|component)"/gu, '$1 "$2=N" in "plane"')
    .replace(/"axes" to ([^.]+)\./gu, '"axes=ACROSS:DOWN" in "plane" to $1.')
    .replace(/"at"/gu, '"plane"')
    .replace(/ ?Set "store" to "disk"[^.]*\./gu, '')
    .replace(/ ?(?:For the whole page, import|Or run|Read them with)\b.*$/gu, '')
    .replace(', or use scan.', '.')
    .replace(' or choose a reader explicitly', '')
    // 0.30.0 says this about a picture with a small red mark too.
    .replace(/ ?All of it has one color\./gu, '')
    .replace(/^Reading the input failed\. /u, '')
    .replace(' Check that the file is complete and that inspect can open it.', '')
    // The agent cannot raise a limit. The person who set up the tool can.
    .replace(
      /(,?) or (?:raise|allow about [\d.]+ \w+ with) max\w+(?: and max\w+)? in "?limits"?/gu,
      ', or ask the person to raise "limits" of this tool',
    )
    .replace(/\d+\.\d{6,}/gu, (value) => `${Number(Number(value).toPrecision(6))}`)

/** What a picture does not show, with a long unit of the file in quotes. */
export const hiddenIn = ({ hidden, unit }: Pick<ViewPicture, 'hidden' | 'unit'>) =>
  inFields(unit && unit.length > 16 ? hidden.replaceAll(unit, () => unitText(unit)) : hidden)

const sizeOf = (width = 0, height = 0) => `${count(width)} x ${count(height)} pixels`

/** One line about the file: its format, its images and what each axis is. */
export function describe(name: string, info: Inspection, dataset?: number) {
  const { format = 'unknown format', pdf, image, datasets, datasetCount, layers } = info
  const start = `${clean(name)}: ${format}`
  if (pdf) {
    const broken = pdf.rebuilt
      ? ' The file is damaged and was repaired for reading, so pages and words can be missing.'
      : ''
    return `${start}, ${count(pdf.pageCount)} page${pdf.pageCount === 1 ? '' : 's'}.${broken}`
  }
  const shown = datasets.find(({ index }) => index === (dataset ?? 0))
  if (image) {
    const { displayWidth, displayHeight, bitDepth = 8 } = image
    const deep = bitDepth > 8 ? `, ${bitDepth} bits` : ''
    const named = layers?.items.flatMap(({ dataset, name: layer }) =>
      dataset === undefined ? [] : [`${dataset} ${quoted(layer, 40)}`],
    )
    const some = named?.length
      ? ` ${count(layers?.count ?? 0)} layers. Set "dataset" to see one alone: ${named.slice(0, 12).join(', ')}${named.length > 12 || layers?.nextDataset !== undefined ? ' and more' : ''}.`
      : ''
    return `${start}, ${sizeOf(displayWidth, displayHeight)}${deep}.${some}`
  }
  if (!shown) return `${start}, ${count(datasetCount)} images.`
  const axes = shown.axes.map(({ id, length, unit, coordinates }) => {
    const step =
      unit && coordinates.type === 'linear' && length > 1
        ? ` (${Number(Math.abs(coordinates.step).toPrecision(4))} ${unitText(unit)} each)`
        : ''
    return `${id} ${count(length)}${step}`
  })
  const type = shown.sampleType ? `, ${shown.sampleType}` : ''
  const images = datasetCount > 1 ? `, ${count(datasetCount)} images. "dataset" ${shown.index}` : ''
  return `${start}${images}${type}. Axes: ${axes.join(', ')}.`
}

/** How to get from a pixel of the picture to a pixel of the file. */
export function wayBack(position: ViewPicture['position'], name = 'the file') {
  const start = `Position: pixel (px, py) of the picture, from 0, is pixel (x, y) of ${name}: `
  const [first, ...more] = position
  if (first && !more.length) return `${start}x = ${first.x}, y = ${first.y}`
  const strips = position.map(({ x, y, px, py }) => {
    const part = px ? `px ${px[0]} to ${px[1]}` : py ? `py ${py[0]} to ${py[1]}` : ''
    return `${part}: x = ${x}, y = ${y}`
  })
  return start + strips.join('; ')
}
