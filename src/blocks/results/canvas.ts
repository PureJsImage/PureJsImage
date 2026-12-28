import type { CropOptions } from '../../pipeline.ts'

type Rgb = readonly [number, number, number]

/** Three bytes for each pixel, row by row. */
export interface Colors {
  readonly data: Uint8Array
  readonly width: number
  readonly height: number
}

// The library ships no font. Seven base-32 digits hold the rows of one 5 by 7 letter.
// \u039c is the Greek letter that an uppercase micro sign becomes.
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,:-+/_? ()\u00b2"\u039c%#='
const shapes =
  'ehhvhhhuhhuhhuehgggheuhhhhhuvgguggvvggugggehgnhhfhhhvhhhe44444e72222ichikokihggggggvhrllhhh' +
  'hpljhhhehhhhheuhhugggehhhliduhhukihfgge11uv444444hhhhhhehhhhha4hhhllrhhha4ahhhha4444v1248gv' +
  'ehjlphe4c4444eeh168gvu11e11u26aiv22vgu11he68guhhev124888ehhehheehhf12c00000cc0000c480cc0cc0' +
  '000v000044v44011248gg000000veh12404000000024888428422248c24e000aa000000hhhjtgoo248jj' +
  'aavavaa00v0v00'

const around = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
] as const

/** A picture that text and other pictures are drawn on. */
export class Canvas {
  readonly data: Uint8Array
  readonly width: number
  readonly height: number
  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.data = new Uint8Array(width * height * 3).fill(24)
  }

  fill(area: CropOptions, red: number, green: number, blue: number) {
    const right = Math.min(this.width, area.x + area.width)
    const bottom = Math.min(this.height, area.y + area.height)
    for (let y = Math.max(0, area.y); y < bottom; y++)
      for (let x = Math.max(0, area.x); x < right; x++) {
        const at = (y * this.width + x) * 3
        this.data[at] = red
        this.data[at + 1] = green
        this.data[at + 2] = blue
      }
  }

  /** Write one line. Long text gets the small letters first and is cut only if it still overflows. */
  text(value: string, x: number, y: number, size: number, room: number, tone = 240) {
    const scale = value.length * 6 * size <= room ? size : 1
    const fits = Math.floor(room / (6 * scale))
    const shown = value.length > fits ? `${value.slice(0, fits - 2)}..` : value
    for (const [index, letter] of [...shown.toUpperCase()].entries()) {
      const at = letters.indexOf(letters.includes(letter) ? letter : '?') * 7
      for (let row = 0; row < 7; row++) {
        const bits = Number.parseInt(shapes[at + row] ?? '0', 32)
        for (let column = 0; column < 5; column++)
          if (bits & (16 >> column))
            this.fill(
              {
                x: x + (index * 6 + column) * scale,
                y: y + row * scale,
                width: scale,
                height: scale,
              },
              tone,
              tone,
              tone,
            )
      }
    }
  }

  /** A number that can be read on any picture. */
  mark(value: string, x: number, y: number) {
    const width = 6 * value.length - 1
    const left = Math.max(1, Math.min(this.width - width - 1, Math.round(x - width / 2)))
    const top = Math.max(1, Math.min(this.height - 8, Math.round(y - 3.5)))
    for (const [across, down] of around)
      this.text(value, left + across, top + down, 1, width + 1, 0)
    this.text(value, left, top, 1, width + 1, 255)
  }

  /** The border of a rectangle. */
  frame({ x, y, width, height }: CropOptions, [red, green, blue]: Rgb = [0, 255, 0]) {
    for (const edge of [
      { x, y, width, height: 1 },
      { x, y: y + height - 1, width, height: 1 },
      { x, y, width: 1, height },
      { x: x + width - 1, y, width: 1, height },
    ])
      this.fill(edge, red, green, blue)
  }

  /** Copy a picture and repeat its pixels `zoom` times. */
  picture({ data, width, height }: Colors, x: number, y: number, zoom: number) {
    for (let row = 0; row < height * zoom; row++) {
      const from = Math.floor(row / zoom) * width * 3
      let to = ((y + row) * this.width + x) * 3
      for (let column = 0; column < width; column++)
        for (let repeat = 0; repeat < zoom; repeat++, to += 3) {
          this.data[to] = data[from + column * 3] ?? 0
          this.data[to + 1] = data[from + column * 3 + 1] ?? 0
          this.data[to + 2] = data[from + column * 3 + 2] ?? 0
        }
    }
  }
}
