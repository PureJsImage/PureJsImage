import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { pinned, wrongInputs } from '../benchmark/image-relations/check/inputs.ts'
import {
  type Answer,
  covered,
  judge,
  scorePlaces,
  scoreSmall,
  tally,
} from '../benchmark/image-relations/check/score.ts'

const box = (x: number, y: number, width = 10, height = 10) => ({ x, y, width, height })

it('counts the part of a changed place that several boxes cover', () => {
  expect(covered(box(0, 0), [])).toBe(0)
  expect(covered(box(0, 0), [box(5, 0)])).toBe(0.5)
  // The common part of two boxes counts once.
  expect(covered(box(0, 0), [box(0, 0, 6, 10), box(4, 0, 6, 5)])).toBeCloseTo(0.8)
})

it('finds changes of two scans and names the other places', () => {
  const changes = [box(100, 100, 50, 20), box(300, 300, 40, 40)]
  const places = [box(110, 105, 30, 10), box(300, 300, 5, 5), box(600, 20)]
  expect(scorePlaces(changes, places)).toEqual({ found: [true, false], wrong: [box(600, 20)] })
  // One large box around everything is no answer.
  expect(scorePlaces(changes, [box(0, 0, 1000, 1000)]).found).toEqual([false, false])
})

it('lets one place count for one small change', () => {
  const changes = [box(10, 10, 8, 8), box(20, 10, 8, 8)]
  expect(scoreSmall(changes, [box(8, 8, 24, 16)])).toEqual({ found: [true, false], wrong: [] })
  expect(scoreSmall(changes, [box(0, 0, 60, 60)]).found).toEqual([false, false])
})

it('fails for fewer right answers, more wrong ones and other questions', () => {
  const answer = (id: string, right: number, wrong = 0, held = false): Answer => ({
    row: 'locate, crops',
    id,
    held,
    asked: 2,
    right,
    wrong,
  })
  const rows = tally([answer('a', 2), answer('b', 1), answer('c', 2, 0, true)])
  expect(rows['locate, crops']?.open).toEqual({ asked: 4, right: 3, wrong: 0, misses: ['b'] })
  expect(judge(rows, rows)).toEqual({ worse: [], better: [] })

  const worse = tally([answer('a', 1, 1), answer('b', 1), answer('c', 2, 0, true)])
  expect(judge(worse, rows).worse).toEqual([
    'locate, crops: 2 right, recorded 3. New: a',
    'locate, crops: 1 wrong, recorded 0. New: a',
  ])
  expect(judge(rows, worse).better).toHaveLength(2)
  expect(judge(tally([answer('a', 2), answer('b', 2)]), rows).worse).toEqual([
    'locate, crops, set aside: 0 questions, recorded 2',
  ])
  expect(judge({}, rows).worse).toEqual(['locate, crops: no questions'])
  expect(judge(rows, {}).worse).toEqual(['locate, crops: no recorded number'])
})

it('names each input that is missing or has other bytes', () => {
  const files = mkdtempSync(join(tmpdir(), 'inputs-'))
  onTestFinished(() => rmSync(files, { recursive: true, force: true }))
  const changed = join(files, pinned.files[0]?.file ?? '')
  mkdirSync(dirname(changed), { recursive: true })
  writeFileSync(changed, 'other')
  const wrong = wrongInputs({ corpus: join(files, 'none'), files })
  expect(wrong).toHaveLength(pinned.files.length + 1)
  expect(wrong[1]).toBe(`${changed} has other bytes than the file in sources.json.`)
  expect(wrong[2]).toMatch(/ is missing or cannot be read\.$/u)
})
