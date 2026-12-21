import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Browser, chromium } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'
import { source } from './inputs.ts'
import { type Id, ids, tasks } from './tasks.ts'

async function browserReference(browser: Browser, script: string, id: Id, folder: string) {
  const page = await browser.newPage()
  try {
    await page.setContent(`<title>${id}</title><body></body>`)
    await page.addScriptTag({ content: script })
    const task = tasks[id]
    const error = new Promise<never>((_, reject) => page.once('pageerror', reject))
    await Promise.race([
      error,
      (async () => {
        await page.locator('input').setInputFiles({
          name: task.input,
          mimeType: 'application/octet-stream',
          buffer: source(id),
        })
        for (const name of task.files) {
          const [download] = await Promise.all([
            page.waitForEvent('download'),
            page.getByText(name, { exact: true }).click(),
          ])
          if (download.suggestedFilename() !== name) throw new Error('Unexpected download name')
          await download.saveAs(join(folder, name))
        }
      })(),
    ])
  } finally {
    await page.close()
  }
}

async function motion(bytes: Buffer, folder: string) {
  const { data, info } = await sharp(bytes, { animated: true })
    .raw()
    .toBuffer({ resolveWithObject: true })
  const width = info.width,
    height = info.pageHeight ?? 0
  const size = width * height
  const mask = Buffer.alloc(size)
  const best = Buffer.alloc(size)
  let after = 0,
    changed = 0
  for (let frame = 1; frame < (info.pages ?? 0); frame++) {
    let count = 0
    for (let i = 0; i < size; i++) {
      const p = (frame * size + i) * 3,
        q = p - size * 3
      const different =
        data[p] !== data[q] || data[p + 1] !== data[q + 1] || data[p + 2] !== data[q + 2]
      mask[i] = different ? 255 : 0
      if (different) count++
    }
    if (count > changed) {
      after = frame
      changed = count
      best.set(mask)
    }
  }
  writeFileSync(join(folder, 'motion.json'), JSON.stringify({ after, before: after - 1, changed }))
  await sharp(best, { raw: { width, height, channels: 1 } })
    .png()
    .toFile(join(folder, 'change.png'))
}

async function microscope(bytes: Buffer, folder: string, choice: boolean) {
  const xml = bytes.toString('utf16le', 13, 13 + bytes.readUInt32LE(9) * 2)
  const channels = Array.from(xml.matchAll(/<ChannelDescription [^>]*BytesInc="(\d+)"/g))
  const dimensions = Array.from(
    xml.matchAll(
      /<DimensionDescription DimID="(\d+)" NumberOfElements="(\d+)"[^>]*BytesInc="(\d+)"/g,
    ),
  )
  const width = Number(dimensions[0]?.[2]),
    height = Number(dimensions[1]?.[2])
  const depths = Number(dimensions[2]?.[2]),
    stride = Number(dimensions[2]?.[3])
  if (choice) {
    const status = depths * channels.length > 1 ? 'ask' : 'ready'
    writeFileSync(
      join(folder, 'decision.json'),
      JSON.stringify({ channels: channels.length, depths, status }),
    )
    return
  }
  // The sole image block follows the XML and the empty project block.
  const offset = bytes.length - stride * depths + Number(channels[1]?.[1])
  const result = Buffer.alloc(width * height)
  let count = 0
  for (let i = 0; i < result.length; i++) {
    let max = 0
    for (let z = 0; z < depths; z++) max = Math.max(max, bytes.readUInt8(offset + z * stride + i))
    result[i] = max
    if (max >= 100) count++
  }
  writeFileSync(join(folder, 'bright.json'), JSON.stringify({ count }))
  await sharp(result, { raw: { width, height, channels: 1 } })
    .png()
    .toFile(join(folder, 'bright.png'))
}

export async function offlineReference(id: Id, folder: string) {
  const input = source(id)
  switch (id) {
    case 'loop':
      await sharp(input, { animated: true })
        .webp({ lossless: true })
        .toFile(join(folder, 'loop.webp'))
      return
    case 'colors':
    case 'scan':
      await sharp(input).png().toFile(join(folder, tasks[id].files[0]))
      return
    case 'choice':
    case 'depth':
      return microscope(input, folder, id === 'choice')
    case 'motion':
      return motion(input, folder)
    default:
      throw new Error('Requires a browser')
  }
}

export async function references(folder: string) {
  const bundle = await build({
    entryPoints: [join(import.meta.dirname, 'page.ts')],
    bundle: true,
    write: false,
  })
  const script = bundle.outputFiles[0]?.text
  if (!script) throw new Error('No browser bundle')
  const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true })
  try {
    for (const id of ids) {
      const dir = join(folder, id)
      mkdirSync(dir)
      if (tasks[id].page) await browserReference(browser, script, id, dir)
      else await offlineReference(id, dir)
    }
  } finally {
    await browser.close()
  }
}
