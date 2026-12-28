import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { local, post } from '../../examples/cloudflare-dynamic-worker/local.ts'
import { rss } from './adapter.mts'
import { record } from './result.ts'
import { counters, version } from './workerd.mts'

export async function agent(file: string, measurements: Record<string, number>) {
  const worker = await local(readFileSync(file, 'utf8'), false, 'stress')
  const code = "export { serve as default } from './image.js'"
  try {
    const url = await worker.ready
    async function state() {
      const value: unknown = await (await worker.dispatchFetch(url)).json()
      assert(
        record(value) && typeof value.instance === 'string' && typeof value.active === 'number',
      )
      return { host: value.instance, active: value.active }
    }
    const { host } = await state()
    const { pid } = counters()
    let guest: string | undefined,
      requests = 0
    const ids = new Set<number>()
    async function picture(input: Uint8Array, cancel = false, group = 1) {
      const request = ++requests
      const packet = Buffer.concat([Buffer.of(cancel ? 0 : group, request), input])
      const start = performance.now()
      const response = await post(worker, code, packet)
      const body = await response.text()
      const ms = performance.now() - start
      assert.equal(response.status, 200, body.slice(0, 150))
      assert.equal(response.headers.get('X-Host-Instance'), host)
      const value: unknown = JSON.parse(body)
      assert(record(value) && record(value.answer) && Array.isArray(value.pictures))
      const answer = value.answer
      assert(typeof answer.instance === 'string' && typeof answer.id === 'number')
      guest ??= answer.instance
      assert.equal(answer.instance, guest, 'Dynamic Worker changed')
      assert.equal(answer.request, request)
      assert(!ids.has(answer.id))
      ids.add(answer.id)
      if (typeof answer.error === 'string')
        throw Object.assign(Error('Job rejected'), { name: answer.error })
      assert.equal(answer.peak, group)
      measurements[`pendingReads${group}`] = answer.peak
      assert.equal(value.pictures.length, 1)
      assert(typeof value.pictures[0] === 'string')
      return { output: new Uint8Array(Buffer.from(value.pictures[0], 'base64')), ms }
    }
    async function refuse() {
      for (let i = 0; i < 100; i++) {
        if ((await state()).active === 4) {
          const response = await post(worker, code, Uint8Array.of(1, 0, 0))
          assert.equal(response.status, 429)
          assert.match(await response.text(), /Four jobs are active/)
          measurements.refused = 1
          return
        }
        await delay(5)
      }
      throw Error('Did not observe four open requests')
    }
    async function snapshot(label: string) {
      const current = await state()
      assert.equal(current.host, host)
      assert.equal(current.active, 0)
      assert.equal(ids.size, requests)
      measurements[`${label}_guestCalls`] = ids.size
      measurements[`${label}_active`] = current.active
      const bytes = pid && rss(pid, 'VmRSS')
      if (bytes) measurements[`${label}_rssBytes`] = bytes
    }
    return {
      picture,
      refuse,
      snapshot,
      versions: {
        miniflare: version('miniflare'),
        workerd: version('workerd'),
        node: process.version,
      },
      dispose: () => worker.dispose(),
      peak: () => (pid ? rss(pid, 'VmHWM') : null),
      identities: () => {
        assert(guest)
        return { hostInstance: host, guestInstance: guest }
      },
    }
  } catch (error) {
    await worker.dispose()
    throw error
  }
}
