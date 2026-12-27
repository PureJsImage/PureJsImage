import type { CheckPlaces } from '../cite/check-places.ts'
import type { SheetOptions } from '../cite/check-sheets.ts'
import { invalidInput } from '../errors.ts'
import { quoted } from '../inspect/pdf-hint.ts'

export function checkName(name: string | undefined) {
  if (name !== undefined && !/\.png$/iu.test(name))
    throw invalidInput('Use --check NEW.png for the pictures.')
  return name
}

/** Leave out previous outputs so the command can be run as printed. */
export function checkAgain(command: string, args: readonly string[]) {
  const keep = ['npx', 'purejsimage', command]
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? ''
    if (arg === '--')
      return hint([...keep, '--check', 'check.png', ...args.slice(i)])
    if (/^--(out|output|pictures|max-tokens|for)(=|$)/u.test(arg)) {
      if (!arg.includes('=')) i++
    } else if (arg !== '--overwrite') keep.push(arg)
  }
  return hint([...keep, '--check', 'check.png'])
}

const hint = (args: readonly string[]) =>
  `See the marked places in one picture: ${args.map(quoted).join(' ')}`

export interface SheetFile {
  path: string
  data: Uint8Array
}
export async function saveSheets(
  name: string,
  plan: CheckPlaces,
  options: SheetOptions,
  write: (files: SheetFile[]) => Promise<void>,
  choose: string,
) {
  const { sheetsOf } = await import('../cite/check-sheets.ts')
  const { sheets, shown, omitted, notes } = await sheetsOf(plan, options)
  if (!shown && !omitted) return 'Nothing to check. No picture written.'
  const files = sheets.map((data, i) => ({
    path: i ? `${name.slice(0, -4)}-${i + 1}${name.slice(-4)}` : name,
    data,
  }))
  if (files.length) await write(files)
  const paths = files.map((f) => f.path).join(', ')
  const message = shown
    ? `Check ${shown} ${shown === 1 ? 'place' : 'places'} in ${paths}.`
    : 'No picture written.'
  const more = omitted
    ? ` ${omitted} ${omitted === 1 ? 'place' : 'places'} not shown. ${choose}`
    : ''
  return [message + more, ...notes].join(' ')
}
