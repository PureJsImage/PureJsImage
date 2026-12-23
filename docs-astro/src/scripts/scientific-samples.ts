import type { ScientificWorkerRequest } from './scientific-types.ts'

const samples = {
  hela: { mode: 'surface', path: 'hela/hela-z.gsf' },
  mound: { mode: 'surface', path: 'synthetic-afm.gsf' },
  apple: { mode: 'hyperspectral', path: 'apple/square.bin', header: 'apple/square.hdr' },
  envi: {
    mode: 'hyperspectral',
    path: 'synthetic-hyperspectral.bin',
    header: 'synthetic-hyperspectral.hdr',
  },
  nuclei: { mode: 'hyperspectral', path: 'nuclei/foreground.dat', header: 'nuclei/foreground.hdr' },
  classification: {
    mode: 'hyperspectral',
    path: 'synthetic-classification.dat',
    header: 'synthetic-classification.hdr',
  },
  eagle: { mode: 'fits', path: 'eagle/pillars-f656n.fits' },
  cube: { mode: 'fits', path: 'synthetic-cube.fits' },
} as const

export type Sample = keyof typeof samples
export function isSample(id: string | null): id is Sample {
  return id !== null && Object.hasOwn(samples, id)
}
export const sampleMode = (id: Sample) => samples[id].mode

// Verify the exact inputs before showing a source credit or using parent coordinates.
const integrity = new Map([
  ['hela/hela-z.gsf', 'sha256-eGBsquTULS2c2wD/f4QlH19vm4yrwIUTVNy5AoopaKg='],
  ['apple/square.hdr', 'sha256-8yZdRC9A+ywGEwpeAkgtMj91grbZ/pDhKmDPhYCtczw='],
  ['apple/square.bin', 'sha256-2GE/0gOCLAm0sHnGlmujqIJKN5w8+5opAqe/XhS4p+4='],
  ['nuclei/foreground.hdr', 'sha256-40lBdn1tNU9OCknpWzyHjI/1a13uqMobpQc1y98nmAc='],
  ['nuclei/foreground.dat', 'sha256-RG+RFxKbDcr5yJ43kM612KIwEf4GCmhNK9NCoSem/eo='],
  ['eagle/pillars-f656n.fits', 'sha256-TkweC1kCExSzpHjoF0ZCMTGC2ExsuvCnZp5S9IOxnkM='],
])

export async function sampleBytes(path: string, signal: AbortSignal) {
  const response = await fetch(`/demo-data/scientific/${path}`, {
    signal,
    credentials: 'omit',
    integrity: integrity.get(path) ?? '',
  })
  if (!response.ok)
    throw new Error(
      `Could not load the sample (HTTP ${response.status}). Try again or open a local file.`,
    )
  return response.arrayBuffer()
}

export async function openSample(id: Sample, target: Worker, signal: AbortSignal) {
  const bytes = (path: string) => sampleBytes(path, signal)
  const filename = (path: string) => path.slice(path.lastIndexOf('/') + 1)
  const sample = samples[id]
  // The static host requires an extension. The ENVI companion itself has none.
  const name = id === 'apple' ? 'square' : filename(sample.path)
  if (sample.mode === 'hyperspectral') {
    const [header, data] = await Promise.all([bytes(sample.header), bytes(sample.path)])
    signal.throwIfAborted()
    target.postMessage(
      {
        type: 'open-envi',
        headerName: filename(sample.header),
        dataName: name,
        header,
        data,
      } satisfies ScientificWorkerRequest,
      [header, data],
    )
  } else {
    const data = await bytes(sample.path)
    signal.throwIfAborted()
    target.postMessage(
      {
        type: sample.mode === 'fits' ? 'open-fits' : 'open-gsf',
        name,
        data,
      } satisfies ScientificWorkerRequest,
      [data],
    )
  }
}
