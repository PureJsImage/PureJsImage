/** The sizes of the functions. AWS gives one vCPU at 1769 MB and a part of it below. */
export const sizes = [
  { architecture: 'x86_64', memoryMB: 128 },
  { architecture: 'x86_64', memoryMB: 256 },
  { architecture: 'x86_64', memoryMB: 512 },
  { architecture: 'x86_64', memoryMB: 1024 },
  { architecture: 'x86_64', memoryMB: 1769 },
  { architecture: 'arm64', memoryMB: 256 },
] as const
export type FunctionSize = (typeof sizes)[number]
/** `bundled` is the candidate and the job in one file. The others load the installed package. */
export const builds = ['baseline', 'candidate', 'bundled'] as const
export type Build = (typeof builds)[number]

export const functionName = (id: string, build: Build, size: FunctionSize) =>
  `${id}-${build}-${size.architecture.replace('_', '-')}-${size.memoryMB}`

/** Read the times and the memory that AWS writes at the end of the log of one call. */
export function readReport(log: string) {
  // The fields have tabs between them, such as `Duration: 12.3 ms`.
  const fields = new Map(
    (/^REPORT .*$/mu.exec(log)?.[0] ?? '').split('\t').map((part) => {
      const [name = '', value = ''] = part.split(': ')
      return [name, Number.parseFloat(value)]
    }),
  )
  const read = (name: string) => fields.get(name)
  const [durationMs, billedMs] = [read('Duration'), read('Billed Duration')]
  const [memoryMB, maxMemoryMB] = [read('Memory Size'), read('Max Memory Used')]
  if (
    durationMs === undefined ||
    billedMs === undefined ||
    memoryMB === undefined ||
    maxMemoryMB === undefined
  )
    return
  const initMs = read('Init Duration')
  return { durationMs, billedMs, memoryMB, maxMemoryMB, ...(initMs !== undefined && { initMs }) }
}

/** Why a call failed, without account numbers. */
export function failureOf(payload: string) {
  const text = payload.replaceAll(/\d{12}/gu, 'ACCOUNT').slice(0, 300)
  const status = /timed out/iu.test(text)
    ? ('timeout' as const)
    : /signal: killed|OutOfMemory|heap out of memory/iu.test(text)
      ? ('killed' as const)
      : ('failed' as const)
  return { status, reason: text || 'No answer' }
}
