export const mebibyte = 1_048_576
export const maxDimension = 1_000_000
export const maxJobs = 128
export const maxBudgetMiB = 1_048_576

export interface MemorySettings {
  sourceWidth: number
  sourceHeight: number
  outputWidth: number
  outputHeight: number
  channels: number
  depth: number
  jobs: number
  budgetMiB: number
  extraCopy: boolean
}

export const photo: MemorySettings = {
  sourceWidth: 4000,
  sourceHeight: 3000,
  outputWidth: 1200,
  outputHeight: 900,
  channels: 4,
  depth: 8,
  jobs: 4,
  budgetMiB: 256,
  extraCopy: false,
}

export const examples = [
  { label: '12 MP photo', settings: photo },
  {
    label: '24 MP batch',
    settings: {
      ...photo,
      sourceWidth: 6000,
      sourceHeight: 4000,
      outputWidth: 1500,
      outputHeight: 1000,
    },
  },
  {
    label: '16-bit scan',
    settings: {
      ...photo,
      sourceWidth: 10_000,
      sourceHeight: 10_000,
      outputWidth: 1024,
      outputHeight: 1024,
      channels: 1,
      depth: 16,
      jobs: 1,
    },
  },
]

function checkInteger(value: number, max: number, label: string) {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new RangeError(
      `${label} must be a whole number from 1 to ${max.toLocaleString('en-US')}.`,
    )
  }
}

export function estimateBuffers(settings: MemorySettings) {
  const {
    sourceWidth,
    sourceHeight,
    outputWidth,
    outputHeight,
    channels,
    depth,
    jobs,
    budgetMiB,
    extraCopy,
  } = settings
  checkInteger(sourceWidth, maxDimension, 'Source width')
  checkInteger(sourceHeight, maxDimension, 'Source height')
  checkInteger(outputWidth, maxDimension, 'Output width')
  checkInteger(outputHeight, maxDimension, 'Output height')
  checkInteger(channels, 4, 'Channels')
  if (![8, 16, 32].includes(depth)) throw new RangeError('Choose 8, 16 or 32 bits per channel.')
  checkInteger(jobs, maxJobs, 'Concurrent jobs')
  checkInteger(budgetMiB, maxBudgetMiB, 'Pixel budget')

  // Even three full 1,000,000 × 1,000,000 RGBA32 buffers × 128 jobs fit in a safe integer.
  const bytesPerPixel = channels * (depth / 8)
  const source = sourceWidth * sourceHeight * bytesPerPixel
  const output = outputWidth * outputHeight * bytesPerPixel
  const copy = extraCopy ? source : 0
  const perJob = source + output + copy
  const total = perJob * jobs
  const budget = budgetMiB * mebibyte
  return {
    source,
    output,
    copy,
    perJob,
    total,
    budget,
    bytesPerPixel,
    capacity: Math.floor(budget / perJob),
  }
}

export function formatMiB(bytes: number) {
  if (bytes > 0 && bytes < mebibyte / 100) return '<0.01 MiB'
  return `${(bytes / mebibyte).toLocaleString('en-US', { maximumFractionDigits: 2 })} MiB`
}

export function resizeAdvice(reason: string, width: number) {
  if (reason.startsWith('Animated PNG')) return 'This PNG is animated. Choose a still PNG.'
  if (reason.startsWith('Interlaced PNG'))
    return 'This PNG is interlaced. Save it without interlacing.'
  if (reason.startsWith('16-bit PNG'))
    return 'This PNG has 16 bits per channel. Save it with 8 bits per channel.'
  if (reason.startsWith('PNG profile'))
    return 'This PNG contains a color profile. Convert it to sRGB and save it without a profile.'
  if (reason.startsWith('The PNG bound covers a resize without rotation'))
    return 'Save the PNG upright without the orientation tag.'
  if (reason.includes('compression streams'))
    return 'This browser lacks compression streams. Try a browser that supports them.'
  if (reason.startsWith('Choose a smaller')) {
    if (width === 1)
      return 'This image is only one pixel wide. Choose an image wider than the target.'
    return `Choose a smaller width, below ${width} px.`
  }
  return reason
}
