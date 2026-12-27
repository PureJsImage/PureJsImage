import { browserPlatform } from '../browser-platform.ts'
import { allCodecs } from '../codec-entries/all.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import { createImageLibraryForPlatform } from '../image-core.ts'
import { inspectionLimits, maxPages } from '../inspect/limits.ts'
import type { ImageSource } from '../source.ts'
import type { OpenOptions } from './index.ts'
import { preparePicture, textOf } from './picture-words.ts'

const images = createImageLibraryForPlatform(allCodecs, browserPlatform)

export async function grayPages(source: ImageSource, options: OpenOptions) {
  const { signal } = options
  const { maxPixels, maxInputBytes, maxWorkingBytes, maxDecodedBytes } = inspectionLimits(
    options.limits,
  )
  const limits = {
    maxInputBytes,
    maxPixels,
    maxDecodedBytes: Math.min(maxWorkingBytes, maxDecodedBytes),
    maxFrames: maxPages,
  }
  const open = (frame?: number) =>
    images.open(source, {
      limits,
      ...(signal && { signal }),
      ...(frame !== undefined && { frame }),
    })
  const first = await open()
  const info = await first.metadata()
  const pageCount = info.format === 'tiff' ? (info.frames ?? 1) : 1
  return {
    pageCount,
    async gray(page: number) {
      const image = page === 1 ? first : await open(page - 1)
      const { width, height } = page === 1 ? info : await image.metadata()
      if (width * height > 24e6)
        throw limitExceeded('Use a smaller picture for word recognition, up to 24 million pixels.')
      const gray = await image.autoOrient().flatten({ background: '#ffffff' }).grayscale().toRaw()
      if (gray.format !== 'gray8') throw invalidInput('Convert the picture to an 8-bit PNG first.')
      return gray
    },
  }
}

export async function picturePages(source: ImageSource, options: OpenOptions) {
  const { signal, words } = options
  const pages = await grayPages(source, options)
  if (!words)
    throw invalidInput('This picture needs a word reader. Pass "words" or use --words tesseract.')
  return {
    pageCount: pages.pageCount,
    async prepare(page: number) {
      const gray = await pages.gray(page)
      const { answer } = await preparePicture(gray, page, 300, words, signal, pages)
      const size = { width: gray.width, height: gray.height, rotation: 0 }
      return {
        gray,
        answer: answer.then((read) =>
          textOf(read, size, {}, { ...size, lines: [], notes: [] }, true),
        ),
      }
    },
  }
}
