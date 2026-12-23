import { writeFileSync } from 'node:fs'
import sharp from 'sharp'
import { makeDng } from '../../support/dng.ts'

writeFileSync(new URL('sensor.dng', import.meta.url), makeDng())

const preview = await sharp({
  create: { width: 8, height: 6, channels: 3, background: '#ff0000' },
})
  .jpeg()
  .toBuffer()
writeFileSync(new URL('preview.dng', import.meta.url), makeDng({ preview }))
