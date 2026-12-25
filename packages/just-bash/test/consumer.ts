import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type PurejsimageOptions, purejsimage } from '@purejsimage/just-bash'
import { Bash } from 'just-bash'

/** A gray BMP of 40 x 30 pixels. */
function bmp() {
  const [width, height, start] = [40, 30, 54]
  const file = Buffer.alloc(start + width * height * 3, 128)
  file.write('BM')
  file.writeUInt32LE(file.length, 2)
  file.writeUInt32LE(0, 6)
  file.writeUInt32LE(start, 10)
  file.fill(0, 14, start)
  file.writeUInt32LE(40, 14)
  file.writeInt32LE(width, 18)
  file.writeInt32LE(height, 22)
  file.writeUInt16LE(1, 26)
  file.writeUInt16LE(24, 28)
  return new Uint8Array(file)
}

test('a shell inspects, views and converts a file', async () => {
  const options: PurejsimageOptions = { limits: { maxInputBytes: 1_000_000 } }
  const bash = new Bash({
    cwd: '/work',
    files: { '/work/a.bmp': bmp() },
    customCommands: [purejsimage(options)],
  })
  const { stdout } = await bash.exec('purejsimage inspect a.bmp | jq -c "[.image.width, .format]"')
  assert.equal(stdout, '[40,"BMP"]\n')
  const { stdout: name } = await bash.exec('purejsimage view a.bmp | jq -r .picture')
  assert.equal(name, 'a-view.png\n')
  const made = await bash.exec('purejsimage convert a.bmp - --format png --width 20 > b.png')
  assert.equal(made.exitCode, 0, made.stderr)
  const png = Buffer.from(await bash.fs.readFileBuffer('/work/b.png'))
  assert.equal(png.toString('latin1', 1, 4), 'PNG')
  assert.equal(png.readUInt32BE(16), 20)
  assert.equal((await bash.exec('purejsimage inspect /etc/hostname')).exitCode, 1)
  const help = await bash.exec('purejsimage --help')
  assert.match(help.stdout, /^inspect FILE: /)
})
