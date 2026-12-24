import type { Address } from './work.ts'

// Send files only to the comparison window that asked for them on this origin.
export function compare(before: Address, after: Address) {
  const tab = window.open('/compare/#pair', '_blank')
  if (!tab) return false
  const listener = new AbortController()
  const timer = setTimeout(() => listener.abort(), 30000)
  window.addEventListener(
    'message',
    (event: MessageEvent<unknown>) => {
      if (
        event.origin !== location.origin ||
        event.source !== tab ||
        event.data !== 'ready for pair'
      )
        return
      clearTimeout(timer)
      listener.abort()
      tab.postMessage({ before, after }, location.origin)
    },
    { signal: listener.signal },
  )
  return true
}
function address(value: unknown): value is Address {
  return (
    typeof value === 'object' &&
    value !== null &&
    'file' in value &&
    value.file instanceof File &&
    Object.entries(value).every(
      ([key, v]) =>
        key === 'file' ||
        (['frame', 'page', 'dataset'].includes(key) &&
          typeof v === 'number' &&
          Number.isSafeInteger(v) &&
          v >= 0),
    )
  )
}
export function receivePair(open: (a: Address, b: Address) => void) {
  if (location.hash !== '#pair' || !window.opener) return
  const take = (event: MessageEvent<unknown>) => {
    if (event.origin !== location.origin || event.source !== window.opener) return
    const pair = event.data
    if (
      typeof pair !== 'object' ||
      !pair ||
      !('before' in pair) ||
      !('after' in pair) ||
      !address(pair.before) ||
      !address(pair.after)
    )
      return
    window.removeEventListener('message', take)
    window.opener = null
    history.replaceState(null, '', location.pathname)
    open(pair.before, pair.after)
  }
  window.addEventListener('message', take)
  window.opener.postMessage('ready for pair', location.origin)
}
