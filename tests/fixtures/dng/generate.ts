import { writeFileSync } from 'node:fs'
import { makeDng } from '../../support/dng.ts'

writeFileSync(new URL('sensor.dng', import.meta.url), makeDng())
