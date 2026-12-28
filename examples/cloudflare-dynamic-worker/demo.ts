import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { local, post } from './local.ts'
import { jobs, library } from './module.ts'
import { bound, report } from './sample.ts'

const agent = `import { cite } from './image.js'
export default async file => {
  const { picture, ...answer } = await cite(file, {
    page: 1, find: '23.4', near: '5.8 GHz', format: 'png',
    limits: { maxWorkingBytes: 32000000, maxPageSteps: 50000000 }
  })
  return { answer, pictures: picture ? [picture.bytes] : [] }
}`

const binding = process.argv.includes('--binding')
const checkout = process.argv.includes('--checkout')
const [name = checkout ? 'cite-pdf' : 'cite', source, path] = process.argv
  .slice(2)
  .filter((arg) => !arg.startsWith('--'))
const job = jobs.find((j) => j === name)
assert(
  job && ((source && path) || (!source && !path && (job === 'cite' || job === 'cite-pdf'))),
  'Pass a job, an agent module and one file, or omit all three for the sample',
)
assert(
  !binding || job !== 'command',
  'Use the command module inside the agent and supply CommandFiles',
)
const code = source ? readFileSync(source, 'utf8') : binding ? bound : agent
const file = path ? readFileSync(path) : report()
const worker = await local(await library(job, checkout), binding)
try {
  const response = await post(worker, code, file)
  const body = await response.text()
  if (!response.ok) throw new Error(body)
  if (source) console.log(body)
  else {
    const result: unknown = JSON.parse(body)
    assert(
      result &&
        typeof result === 'object' &&
        'answer' in result &&
        'pictures' in result &&
        Array.isArray(result.pictures) &&
        typeof result.pictures[0] === 'string',
      'The sample needs a citation and a picture',
    )
    console.log(JSON.stringify(result.answer, null, 2))
    writeFileSync('evidence.png', Buffer.from(result.pictures[0], 'base64'))
  }
} finally {
  await worker.dispose()
}
