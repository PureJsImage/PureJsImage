import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type PurejsimageOptions, purejsimage } from '@purejsimage/just-bash'
import { Bash, type BashOptions, InMemoryFs } from 'just-bash'
import { fixture, pdf } from './files.ts'

const photo = await fixture('benchmark/agent-tasks/inputs/geyser.jpg')
const small = await fixture('tests/fixtures/webp/simple-filter-256x160.webp')
const files = {
  '/work/photo.jpg': photo,
  '/work/small.webp': small,
  '/work/cube.hdr': await fixture('tests/fixtures/measurement-envi/signal.hdr'),
  '/work/cube.bin': await fixture('tests/fixtures/measurement-envi/signal.bin'),
  '/work/page.pdf': pdf('Power 23.41 dBm, 5 \\265W', 'Second page'),
}
const shell = (options: PurejsimageOptions = {}, bash: Omit<BashOptions, 'customCommands'> = {}) =>
  new Bash({ cwd: '/work', files, customCommands: [purejsimage(options)], ...bash })

const message = (stderr: string): string => JSON.parse(stderr).error.message

test('the commands work with pipes, redirection and jq', async () => {
  const bash = shell()
  const size = await bash.exec(
    'purejsimage inspect small.webp | jq -c "[.image.width, .image.height]"',
  )
  assert.equal(size.stdout, '[256,160]\n')
  const piped = await bash.exec('cat page.pdf | purejsimage inspect - | jq .pdf.pageCount')
  assert.equal(piped.stdout, '2\n')

  // Words outside of ASCII keep their letters on the screen, in a pipe and in a file.
  const line = 'Power 23.41 dBm, 5 µW\n'
  assert.equal((await bash.exec('purejsimage text page.pdf --page 1')).stdout, line)
  const found = await bash.exec('purejsimage text page.pdf 2>/dev/null | grep µW')
  assert.equal(found.stdout, line)
  await bash.exec('purejsimage text page.pdf > words.txt 2> notes.txt')
  assert.equal(await bash.fs.readFile('/work/words.txt'), line)
  assert.match(await bash.fs.readFile('/work/notes.txt'), /This is page 1 of 2/)

  const view = await bash.exec('cd / && purejsimage view work/small.webp --output work/v.png')
  assert.equal(view.exitCode, 0, view.stderr)
  assert.equal(JSON.parse(view.stdout).picture, 'work/v.png')
})

test('bytes on standard output are the bytes of the file', async () => {
  const bash = shell()
  await bash.exec('purejsimage convert small.webp a.png')
  const line = 'purejsimage convert small.webp - --format png'
  const { stderr, exitCode } = await bash.exec(`${line} > b.png && cat small.webp | \
    purejsimage convert - - --format png | cat > c.png`)
  assert.equal(exitCode, 0, stderr)
  assert.equal(stderr, '')
  const [a, b, c] = await Promise.all(
    ['a', 'b', 'c'].map((name) => bash.fs.readFileBuffer(`/work/${name}.png`)),
  )
  assert(a && b && c && a.length > 1000)
  assert.deepEqual(Buffer.compare(a, b), 0)
  assert.deepEqual(Buffer.compare(a, c), 0)
  assert.equal(
    (await bash.exec(`${line} 2>/dev/null | purejsimage inspect - | jq -r .format`)).stdout,
    'PNG\n',
  )
})

test('exit codes tell an error, an open choice and success apart', async () => {
  const bash = shell()
  const run = async (line: string) => {
    const { exitCode, stdout, stderr } = await bash.exec(line)
    return { exitCode, out: stdout !== '', err: stderr !== '' }
  }
  assert.deepEqual(await run('purejsimage inspect photo.jpg'), {
    exitCode: 0,
    out: true,
    err: false,
  })
  assert.deepEqual(await run('purejsimage convert cube.hdr a.png'), {
    exitCode: 2,
    out: true,
    err: false,
  })
  assert.deepEqual(await run('purejsimage inspect nothing.jpg'), {
    exitCode: 1,
    out: false,
    err: true,
  })
  const unknown = await bash.exec('purejsimage crop photo.jpg')
  assert.match(message(unknown.stderr), /Commands: inspect, view, text, cite, convert\./)
  const after = await bash.exec('purejsimage inspect nothing.jpg 2>/dev/null || echo next')
  assert.equal(after.stdout, 'next\n')
})

test('the host sets the limits', async () => {
  const input = await shell({ limits: { maxInputBytes: 1000 } }).exec(
    'purejsimage inspect photo.jpg',
  )
  assert.match(message(input.stderr), /this shell opens files up to 1,000 bytes/)
  const pixels = await shell({ limits: { maxPixels: 1000 } }).exec('purejsimage view photo.jpg')
  assert.match(message(pixels.stderr), /maxPixels \(1000\)/)
  const output = await shell({ limits: { maxOutputBytes: 1000 } }).exec(
    'purejsimage convert small.webp a.png; ls',
  )
  assert.match(message(output.stderr), /larger than 1,000 bytes/)
  assert.doesNotMatch(output.stdout, /a\.png/)
  // The limits of the shell hold too.
  const inherited = await shell({}, { executionLimits: { maxOutputSize: 20_000 } }).exec(
    'purejsimage convert small.webp a.png',
  )
  assert.match(message(inherited.stderr), /larger than 20,000 bytes/)
  const reading = await shell({}, { executionLimits: { maxInputBytes: 5000 } }).exec(
    'purejsimage inspect photo.jpg; echo next',
  )
  assert.match(reading.stderr, /5,?000/)
})

test('an error that ends a script is not turned into a wrong file', async () => {
  // Each file is small enough, and the script reads more than it may.
  const { exitCode, stderr, stdout } = await shell(
    {},
    { executionLimits: { maxInputBytes: photo.length + 1000 } },
  ).exec('purejsimage inspect photo.jpg >/dev/null; purejsimage inspect photo.jpg; echo next')
  assert.notEqual(exitCode, 0)
  assert.match(stderr, /input/i)
  assert.doesNotMatch(stdout, /next/)
})

test('the time limit stops the work, and nothing is written later', async () => {
  const late: string[] = []
  class Watched extends InMemoryFs {
    override async writeFile(...args: Parameters<InMemoryFs['writeFile']>) {
      late.push(args[0])
      return super.writeFile(...args)
    }
  }
  const bash = new Bash({
    cwd: '/work',
    fs: new Watched(files),
    customCommands: [purejsimage()],
    // A fast computer needs less than 100 ms for the picture.
    executionLimits: { maxExecutionTimeMs: 20 },
  })
  const before = late.length
  const { exitCode, stderr } = await bash.exec('purejsimage convert photo.jpg a.png --width 200')
  assert.equal(exitCode, 124)
  assert.match(stderr, /deadline/)
  await new Promise((resolve) => setTimeout(resolve, 1000))
  assert.equal(late.length, before)

  const stop = new AbortController()
  const long = shell().exec('purejsimage convert photo.jpg a.png', { signal: stop.signal })
  setTimeout(() => stop.abort(), 20)
  const stopped = await Promise.race([
    long.then(
      ({ exitCode }) => exitCode,
      () => 'rejected',
    ),
    new Promise((resolve) => setTimeout(resolve, 2000, 'still running')),
  ])
  assert.notEqual(stopped, 0)
  assert.notEqual(stopped, 'still running')
})

test('damaged files end with one line and never throw', async () => {
  const bash = shell()
  let seed = 7
  const next = (max: number) => {
    seed = (seed * 48271) % 2147483647
    return seed % max
  }
  for (const [name, data] of Object.entries({
    'bad.webp': small,
    'bad.pdf': files['/work/page.pdf'],
    'bad.psd': await fixture('tests/fixtures/format-check/im.psd'),
    'bad.tif': await fixture('tests/fixtures/cog/classic-deflate-rgb-nodata.tif'),
  }))
    for (let round = 0; round < 6; round++) {
      const bytes = data.slice(0, round % 2 ? data.length : next(data.length) + 1)
      for (let i = 0; i < 20; i++) bytes[next(bytes.length)] = next(256)
      await bash.fs.writeFile(`/work/${name}`, bytes)
      const { exitCode, stderr } = await bash.exec(
        `purejsimage view ${name} --output v.png --overwrite`,
      )
      assert([0, 1, 2].includes(exitCode), `${name} ${exitCode}`)
      if (exitCode === 1) {
        assert.equal(stderr.trim().split('\n').length, 1)
        assert(message(stderr).length > 10)
      }
    }
})

test('reserves a new name before writing on file systems that support it', async () => {
  class Late extends InMemoryFs {
    override async createExclusive(...args: Parameters<InMemoryFs['createExclusive']>) {
      await this.writeFile(args[0], 'arrived')
      return super.createExclusive(...args)
    }
  }
  const bash = new Bash({ cwd: '/work', fs: new Late(files), customCommands: [purejsimage()] })
  const result = await bash.exec('purejsimage convert small.webp saved.png')
  assert.equal(result.exitCode, 1)
  assert.equal(await bash.fs.readFile('/work/saved.png'), 'arrived')
})
