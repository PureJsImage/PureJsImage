import type { Outline } from '../../text/outlines.ts'

const flat = '，、。…‥—–＿（）｛｝〔〕【】《》〈〉「」『』［］'
const tall = '︐︑︒︙︰︱︲︳︵︶︷︸︹︺︻︼︽︾︿﹀﹁﹂﹃﹄﹇﹈'
const turned = /^[ー―‐〜～‖∥｜＝－…‥—–＿（）｛｝〔〕【】《》〈〉「」『』［］]$/u

/** The character for the same mark in vertical text, if Unicode has one. */
export const verticalForm = (letter: string) => (letter ? tall[flat.indexOf(letter)] : undefined)

/** Whether a mark without a vertical form in a font is drawn with a quarter turn. */
export const turns = (letter: string) => turned.test(letter)

/**
 * Turn a glyph clockwise around the center of its square. The wave dash and the long
 * vowel mark are also mirrored in vertical Japanese text.
 */
export function turn(outline: Outline, letter: string): Outline {
  const { x, y, length } = outline
  const side = /[ー〜～]/u.test(letter) ? -1 : 1
  return {
    ...outline,
    x: Float64Array.from({ length }, (_, i) => 0.5 + side * (Number(y[i]) - 0.38)),
    y: Float64Array.from({ length }, (_, i) => 0.88 - Number(x[i])),
  }
}
