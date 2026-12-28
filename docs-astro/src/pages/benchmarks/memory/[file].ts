import { csv } from '../../../../../benchmark/isolates/report.mts'
import { example } from '../../../data/runtime-example.ts'

export function getStaticPaths() {
  return [{ params: { file: 'example.json' } }, { params: { file: 'example.csv' } }]
}

export function GET({ params }: { params: { file: string } }) {
  if (params.file === 'example.json') return Response.json(example)
  return new Response(csv(example), { headers: { 'Content-Type': 'text/csv' } })
}
