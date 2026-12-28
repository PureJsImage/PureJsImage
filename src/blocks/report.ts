import type { OperationJsonObject, OperationJsonValue } from '../operations/descriptor.ts'
import type { ProgramStep } from './check.ts'
import { isObject } from './other.ts'
import type { Finding } from './shared/findings.ts'
import { short } from './shared/words.ts'
import { type Advice, notesOf, type Step, sourceArea, wholeArea } from './step.ts'

function text(value: OperationJsonValue | undefined): string {
  if (typeof value === 'number') return short(value)
  if (typeof value === 'string') return value
  if (isObject(value) && Object.keys(value).every((key) => key === 'min' || key === 'max')) {
    const { min, max } = value
    if (min === undefined) return `up to ${text(max)}`
    return max === undefined ? `from ${text(min)}` : `${text(min)} to ${text(max)}`
  }
  const json = JSON.stringify(value) ?? ''
  return json.length > 60 ? `${json.slice(0, 57)}...` : json
}

/** `before (channel 1, z all) after project, blur`, or the name of an earlier step. */
function imageText(value: OperationJsonValue | undefined): string {
  if (!isObject(value)) return text(value)
  const { file = 'source', at, ...open } = isObject(value.open) ? value.open : {}
  const steps = Array.isArray(value.steps) ? value.steps.filter(isObject) : []
  const chosen = Object.entries({ ...open, ...(isObject(at) ? at : {}) })
  const details = chosen.map(([key, item]) => `${key} ${text(item)}`).join(', ')
  const names = steps.map((step) => Object.keys(step).find((key) => key !== 'name')).join(', ')
  return `${text(file)}${details ? ` (${details})` : ''}${names ? ` after ${names}` : ''}`
}

/** The parameters that differ from their defaults. `used` holds the numbers that were found. */
export function settingsOf(
  { definition, values }: ProgramStep,
  used: OperationJsonObject = values,
): string {
  const { x, y, width, height } = values
  if (typeof x === 'number' && typeof height === 'number')
    return `${text(width)} x ${text(height)} at ${x}, ${text(y)}`
  return Object.entries(values)
    .flatMap(([key, value]) => {
      const field = definition.parameters[key]
      if (field && 'default' in field && field.default === value) return []
      if (field?.type === 'array' && field.items === 'image' && Array.isArray(value))
        return value.map(imageText)
      if (field?.type === 'image') {
        const image = imageText(value)
        if (image === key || image.startsWith(`${key} `))
          return [`input "${key}"${image.slice(key.length)}`]
        return [`${key} ${image}`]
      }
      if (field?.type === 'images' && isObject(value))
        return Object.entries(value).map(([id, image]) => `${id} = ${imageText(image)}`)
      const found = used[key]
      if (typeof found === 'number' && typeof value !== 'number')
        return [`${key} ${short(found)} (${text(value)})`]
      return [`${key} ${text(value)}`]
    })
    .join(', ')
}

const kinds = { color: 'color image', mask: 'mask', labels: 'label image' } as const

/** What was opened, and which part of it was read. */
function inputLine({ image, layout, components, meaning }: Step, start: Step) {
  const { width, height } = sourceArea(layout, wholeArea(image))
  const { kind, type } = image
  const what =
    kind === 'values'
      ? `${type} image${components.length > 1 ? ` with ${components.length} values per pixel` : ''}`
      : kinds[kind]
  const [scaleX, scaleY] = [Math.abs(layout.scaleX), Math.abs(layout.scaleY)]
  const part = sourceArea(start.layout, wholeArea(start.image))
  return [
    `Input ${width} x ${height} ${what}.`,
    ...(part.width === width && part.height === height
      ? []
      : [`Region ${part.width} x ${part.height} at ${part.x}, ${part.y}.`]),
    scaleX === 1 && scaleY === 1
      ? 'Read at full size.'
      : `Read from a smaller copy. One pixel covers ${short(scaleX)} x ${short(scaleY)} pixels of the input, so counts and areas are estimates.`,
    ...(meaning ? [meaning] : []),
  ].join(' ')
}

/** Everything that the report is made from. */
export interface Told {
  /** The input before and after the region of `open`, and then what each step gives. */
  readonly input: Step
  readonly trail: readonly Step[]
  readonly steps: readonly ProgramStep[]
  /** The same steps with the numbers that were found. */
  readonly used: readonly OperationJsonObject[]
  /** What was found in each step. Step 0 is the input. */
  readonly findings: ReadonlyMap<number, readonly Finding[]>
  /** Something about the whole result. */
  readonly more: readonly string[]
}

/** Plain text for a person or an agent. At most one line of advice of each kind. */
export function reportOf({ input, trail, steps, used, findings, more }: Told): string {
  const [start = input] = trail
  const last = trail.at(-1) ?? start
  const advice = new Map<string, string>()
  const add = ({ kind, text }: Advice) => {
    if (!advice.has(kind)) advice.set(kind, text)
  }
  for (const [step, found] of findings) {
    // A later choice of objects has numbers of its own.
    const chosen = steps.some(
      ({ definition: { table, gives } }, i) =>
        i >= step && table && gives === 'labels' && findings.has(i + 1),
    )
    const replaced = chosen && steps[step - 1]?.definition.gives === 'labels'
    for (const { advice } of found)
      for (const one of advice) if (!replaced || one.kind === 'clipped') add(one)
  }
  const colorful = [...findings.values()].flat().some((finding) => finding.colorful)
  // Gray shows most pictures well. It is worth a check only when colors differ at equal brightness.
  const facts: string[] = []
  for (const one of last.advice ?? [])
    if (one.kind !== 'gray') add(one)
    else if (colorful)
      add({
        ...one,
        text: `${one.text} Some colors look the same in gray, so check that it shows what you want to find.`,
      })
    else if (!facts.length) facts.push(one.text)
  const textAt = (step: number) =>
    (findings.get(step) ?? []).flatMap(({ text }) => (text ? [text] : [])).join('. ')
  const known = textAt(0)
  return [
    `${inputLine(input, start)}${known ? ` ${known}` : ''}`,
    ...steps.map((step, i) => {
      const { block, name } = step
      const values = used[i]?.[block]
      const found = textAt(i + 1)
      const settings = settingsOf(step, isObject(values) ? values : step.values)
      return `${i + 1} ${block}${settings ? ` ${settings}` : ''}${name ? ` as "${name}"` : ''}${found ? `: ${found}` : ''}`
    }),
    ...notesOf(last.notes),
    ...facts,
    ...more,
    ...[...advice.values()].map((text) => `CHECK ${text}`),
  ].join('\n')
}
