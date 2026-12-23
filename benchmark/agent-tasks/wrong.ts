import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { source } from './inputs.ts'
import { type Id, tasks } from './tasks.ts'

// Preserve companion artifacts so a missing file can never explain a rejection.
export async function wrong(id: Id, good: string, bad: string) {
  mkdirSync(bad)
  for (const name of tasks[id].files) copyFileSync(join(good, name), join(bad, name))
  const first = tasks[id].files[0]
  const path = join(bad, first)
  const input = source(id)
  switch (id) {
    case 'upload':
      await sharp(input).resize(1024, 683).flop().webp({ quality: 60 }).toFile(path)
      return
    case 'portrait':
      await sharp(input).resize(400, 400, { fit: 'fill' }).jpeg().toFile(path)
      return
    case 'white':
      await sharp(input).flatten({ background: 'black' }).jpeg().toFile(path)
      return
    case 'loop':
      await sharp(input, { animated: true }).webp({ lossless: true, delay: 50 }).toFile(path)
      return
    case 'poster':
      await sharp(input, { page: 1 }).jpeg({ quality: 95 }).toFile(path)
      return
    case 'colors':
      await sharp(input).greyscale().png().toFile(path)
      return
    case 'scan':
      await sharp(input).negate().png().toFile(path)
      return
    case 'relief':
      await sharp(join(good, first)).removeAlpha().negate().png().toFile(path)
      return
    case 'samples': {
      const patch = readFileSync(path)
      // A valid array from one column farther right.
      for (let y = 0; y < 32; y++) {
        const start = 324 + ((80 + y) * 300 + 101) * 4
        input.copy(patch, patch.length - 8192 + y * 256, start, start + 256)
      }
      writeFileSync(path, patch)
      return
    }
    case 'choice':
      writeFileSync(path, JSON.stringify({ channels: 4, depths: 7, status: 'ready' }))
      return
    case 'count':
      await sharp(input).png().toFile(join(bad, 'marked.png'))
      return
    case 'dense':
      await sharp(input)
        .extract({ left: 0, top: 0, width: 64, height: 64 })
        .png()
        .toFile(join(bad, 'tile.png'))
      return
    case 'scale':
      writeFileSync(path, JSON.stringify({ pixels: 1325, um2: 1325 }))
      return
    case 'panels':
      await sharp(join(good, first)).flop().png().toFile(path)
      return
    case 'stencil':
      await sharp(input).extractChannel('alpha').threshold(1).png().toFile(join(bad, 'cut.png'))
      return
    case 'focus':
      writeFileSync(
        path,
        JSON.stringify({ left: 14.6851, right: 64.8853, winner: 'right', factor: 50.2002 }),
      )
      return
    case 'volume':
      writeFileSync(path, JSON.stringify({ count: 36230, um3: 0.982178222485846e-18 }))
      return
    case 'motion':
      writeFileSync(path, JSON.stringify({ before: 46, after: 47, changed: 529 }))
      return
    case 'cube':
      writeFileSync(
        path,
        JSON.stringify({ means: [117.427, 126.1862, 129.6292], combined: 129.6292 }),
      )
      return
    case 'depth': {
      const start = 8967 + (3 * 4 + 1) * 512 * 512
      await sharp(input.subarray(start, start + 512 * 512), {
        raw: { width: 512, height: 512, channels: 1 },
      })
        .png()
        .toFile(join(bad, 'bright.png'))
      return
    }
  }
}
