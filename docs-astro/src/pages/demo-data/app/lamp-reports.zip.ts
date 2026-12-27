/// <reference types="astro/client" />
import { publicDir } from 'astro:config/server'
import { readdir, readFile } from 'node:fs/promises'
import { arrayBuffer } from 'node:stream/consumers'
import { ZipArchive } from 'archiver'

export const prerender = true

/** The sample reports and their job in one folder, for people who want to run the guide. */
export async function GET(): Promise<Response> {
  const folder = new URL('demo-data/app/lamps/', publicDir)
  const reports = (await readdir(new URL('reports/', folder))).sort()
  const archive = new ZipArchive({ store: true })
  for (const name of ['lamps.json', ...reports.map((name) => `reports/${name}`)])
    archive.append(await readFile(new URL(name, folder)), {
      name: `lamp-reports/${name}`,
      date: new Date('1980-01-01T00:00:00Z'),
    })
  const [bytes] = await Promise.all([arrayBuffer(archive), archive.finalize()])
  return new Response(bytes, { headers: { 'Content-Type': 'application/zip' } })
}
