import { reference } from '../../../../data/docs/markdown.ts'
import { docsVersion } from '../../../../data/docs/version.ts'

export const prerender = true
export const getStaticPaths = () => [{ params: { version: docsVersion } }]

export function GET(): Response {
  return Response.json(reference(true))
}
