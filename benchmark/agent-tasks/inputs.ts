import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { type Id, type Input, prompt, tasks } from './tasks.ts'

const root = resolve(import.meta.dirname, '../..')
const site = 'docs-astro/public/demo-data/scientific/'
const local = 'benchmark/agent-tasks/inputs/'
const usgs =
  'Old Faithful, USGS Communications and Publishing, US public domain. https://commons.wikimedia.org/wiki/File:Old_Faithful_(121394).jpg'
const cc = 'CC BY 4.0 https://creativecommons.org/licenses/by/4.0/'
const tiff =
  'LibTIFF contributors, v4.7.1 test/images.\n' +
  readFileSync(join(root, local, 'libtiff.txt'), 'utf8')
const mit = readFileSync(join(root, 'LICENSE'), 'utf8')

// Hash the file handed to the participant, after decompression and credit edits.
export const inputs: Record<Input, { path: string; sha: string; credit: string }> = {
  'geyser.jpg': {
    path: `${local}geyser.jpg`,
    sha: 'a0350082cc3561ecae3c776ed32eb82becc5e27907a7a9d99d0916d959d1c6fc',
    credit: `${usgs} Recompressed.`,
  },
  'pair.png': {
    path: `${local}pair.png`,
    sha: '2a34613bbc8f688bd60898f3ce60660241426fd1d930566afd80a922de93ddd8',
    credit: `${usgs} Cropped and processed for comparison.`,
  },
  'portrait.webp': {
    path: `${local}portrait.webp`,
    sha: '50b2aad522622443c9ecbba41353360dd144127b3248a96cd814b1f8691e44b7',
    credit:
      'Federal Bureau of Investigation, US public domain. https://commons.wikimedia.org/wiki/File:Acting_FBI_Director_Brian_Driscoll.webp',
  },
  'box.gif': {
    path: `${local}box.gif`,
    sha: 'cac50c006181509f3b7662284c024d60bc3bccdfabc3db20ad41831a448bb43e',
    credit:
      'Maschen, CC0 1.0. https://commons.wikimedia.org/wiki/File:Square_box_accelerating_trial_animation_2.gif',
  },
  'scan.tiff': {
    path: `${local}scan.tiff`,
    sha: '9b303ec8e0dc83e9099af6a8c0d837772caad953d72995ad34e2f842fb66e83f',
    credit: tiff,
  },
  'print.tiff': {
    path: `${local}print.tiff`,
    sha: '9ef8051e9aa19f7439fdec77c7e5bdffef442572937287a83b5938bd02464286',
    credit: tiff,
  },
  'penguin.webp': {
    path: 'benchmark/corpus/files/webp-lossless-tux-386x395.webp',
    sha: '67d332b637d19997ca95359099067205ce28226d15320ae8f17da51e4f814c95',
    credit: 'Fizyplankton, public domain. https://developers.google.com/speed/webp/gallery2',
  },
  'mask.png': {
    path: `${local}mask.png`,
    sha: 'b796bf9dac0c7a2e66e9e960a2b9fb35414936183a92b3da729e5fbd307884f1',
    credit:
      'Johanna Jukkala and Guillaume Jacquemet (2023), Image 76 manual nuclei. https://doi.org/10.5281/zenodo.7949940 ' +
      cc +
      ' Cropped at (80,80), merged positive labels and mapped to white.',
  },
  'surface.gsf': {
    path: `${site}hela/hela-z.gsf`,
    sha: '78606caae4d42d2d9cdb00ff7f84251f5f6f9b8cabc0851354dcb9028a2968a8',
    credit:
      'Florina Marxer, Carlos Sanchez-Cano, Marta Gallego, Tomasz Wrobel, Wolfgang J. Parak, Rainer Hillenbrand and Martin Schnell (2025). HeLa Z topography, renamed. https://doi.org/10.5281/zenodo.15789575 ' +
      cc,
  },
  'microscope.lif': {
    path: `${site}leica/dendrites.lif.gzip`,
    sha: '220ccac30a7796f2a8ee50b5035eb31f0d2e7c5b2a49c288b032369f06f5fc6d',
    credit:
      '© Peter Zentis, University of Cologne (2022). https://doi.org/10.5281/zenodo.6606445 ' +
      cc +
      ' First series extracted, project details removed, extraction comment anonymized.',
  },
  'lake.jpg': {
    path: 'docs-astro/public/fixtures/exif/orientation-5.jpg',
    sha: 'a7f9f6a4c15d5af426196fb4b02bc6ce380bdd42faafbf2c02c064f422e1ee06',
    credit: mit,
  },
  'sky.fits': {
    path: `${site}synthetic-cube.fits`,
    sha: '8aeea7aec454fa81a9b36bebc2c64dbb63a59622bbe341e34f093a216e11e1e6',
    credit: `Synthetic image. Generation comment anonymized.\n${mit}`,
  },
}

export function digest(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex')
}
export function source(id: Id) {
  const name = tasks[id].input
  const input = inputs[name]
  const file = readFileSync(join(root, input.path))
  const bytes = name === 'microscope.lif' ? gunzipSync(file) : file
  if (name === 'microscope.lif' || name === 'sky.fits') {
    const encoding = name === 'microscope.lif' ? 'utf16le' : 'ascii'
    const offset = bytes.indexOf(Buffer.from('PureJsImage', encoding))
    if (offset < 0) throw new Error('Missing generation comment')
    bytes.write('The authors', offset, encoding)
  }
  if (digest(bytes) !== input.sha) throw new Error(`Input hash mismatch for ${name}`)
  return bytes
}

export function stage(id: Id, folder: string) {
  const bytes = source(id)
  const name = tasks[id].input
  mkdirSync(folder)
  mkdirSync(join(folder, 'answer'))
  writeFileSync(join(folder, name), bytes)
  writeFileSync(join(folder, 'CREDIT.txt'), `${inputs[name].credit}\n`)
  writeFileSync(join(folder, 'TASK.md'), prompt(id))
}
