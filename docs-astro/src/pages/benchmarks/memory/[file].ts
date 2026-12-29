import { csv } from '../../../../../benchmark/isolates/report.mts'
import { readResult } from '../../../../../benchmark/isolates/result.ts'
import data from '../../../data/runtime-results.json' with { type: 'json' }

const run = readResult(data)

export function getStaticPaths() {
  return [{ params: { file: 'results.json' } }, { params: { file: 'results.csv' } }]
}

export function GET({ params }: { params: { file: string } }) {
  if (params.file === 'results.json') return Response.json(run)
  return new Response(csv(run), { headers: { 'Content-Type': 'text/csv' } })
}
