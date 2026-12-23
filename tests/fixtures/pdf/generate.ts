import { writeFileSync } from 'node:fs'
import { pdf, twoPages } from '../../helpers/pdf.ts'

writeFileSync(new URL('rotated.pdf', import.meta.url), pdf(undefined, undefined, '/Rotate 90'))
writeFileSync(new URL('mirror.pdf', import.meta.url), twoPages())
