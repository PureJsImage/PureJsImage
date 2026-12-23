import { readFileSync } from 'node:fs'

// On Linux getrusage can include the parent's resident pages from before exec.
// VmHWM belongs to the current address space.
export function peakBytes() {
  if (process.platform !== 'linux') return process.resourceUsage().maxRSS * 1024
  const status = readFileSync('/proc/self/status', 'utf8')
  const kb = Number(/^VmHWM:\s+(\d+) kB$/mu.exec(status)?.[1])
  if (!Number.isSafeInteger(kb)) throw Error('Cannot read the peak resident set')
  return kb * 1024
}
