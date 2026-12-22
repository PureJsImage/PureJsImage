import { llms } from '../data/llms.ts'

export const prerender = true
export const GET = () =>
  new Response(llms, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
