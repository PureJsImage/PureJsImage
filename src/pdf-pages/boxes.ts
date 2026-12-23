import type { File } from '../readers/pdf/file.ts'
import { bad, type Dict, name } from '../readers/pdf/syntax.ts'
import type { PageFont, PageFontOptions, PageGlyph } from './font.ts'

// Temporary metrics for the drawing tests until the font reader lands.
export async function openPageFont(
  file: File,
  font: Dict,
  _options: PageFontOptions,
): Promise<PageFont> {
  const first = file.get(font.get('FirstChar')) ?? 0
  const widths = file.get(font.get('Widths'))
  const encoding = name(file.get(font.get('Encoding')))
  const pair = encoding === 'Identity-H' || encoding === 'Identity-V'
  const vertical = encoding === 'Identity-V'
  return {
    substitute: name(file.get(font.get('BaseFont'))) ?? 'unnamed font',
    vertical,
    glyphs(bytes) {
      const glyphs: PageGlyph[] = []
      for (let i = 0; i < bytes.length; i++) {
        const code = pair ? Number(bytes[i]) * 256 + (bytes[++i] ?? bad()) : Number(bytes[i])
        const w =
          Array.isArray(widths) && typeof first === 'number' ? file.get(widths[code - first]) : null
        const width = typeof w === 'number' ? w / 1000 : pair ? 1 : 0.5
        glyphs.push({
          code,
          bytes: pair ? 2 : 1,
          width: vertical ? -width : width,
          ...(vertical ? { origin: [0.5, 0.88] as const } : {}),
        })
      }
      return glyphs
    },
  }
}
