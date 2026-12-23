// The form of one step, made from the description of its block.
import type { BlockDescription } from 'purejsimage/blocks'
import { button, h, option } from './dom.ts'
import { type Field, fieldOf, inside, type Surroundings, startOf } from './fields.ts'
import { firstSentence, words } from './numbers.ts'
import { isValues, type Json, type Values } from './program.ts'

const required = (rules: readonly { readonly required: readonly string[] }[] = []) =>
  rules.flatMap((rule) => rule.required)

/** Values for a new step: those of its example, but fitted to the picture where the page can. */
export function startValues(
  { name, example, parameters }: BlockDescription,
  around: Surroundings,
): Values {
  const step = example.find((item) => isValues(item) && Object.hasOwn(item, name))
  const shown = inside(isValues(step) ? step[name] : undefined)
  const [first] = required(parameters.oneOf)
  const wanted = new Set([
    ...Object.keys(shown),
    ...parameters.required,
    ...(first && !Object.keys(shown).length ? [first] : []),
  ])
  return Object.fromEntries(
    Array.from(wanted, (key): [string, Json] => {
      const schema = inside(parameters.properties[key])
      const limited = 'minimum' in schema || 'exclusiveMinimum' in schema
      const sample = schema.anyOf !== undefined && typeof shown[key] === 'number'
      const place = ['x', 'y', 'width', 'height'].includes(key) && around.width !== undefined
      const own = shown[key]
      return [
        key,
        own === undefined || sample || (place && limited) ? startOf(schema, key, around) : own,
      ]
    }),
  )
}

/** Tell if the values hold a rectangle that can be drawn on the picture. */
export const holdsRectangle = ({ parameters }: BlockDescription) =>
  ['x', 'y', 'width', 'height'].every((key) => parameters.required.includes(key))

export function controlsOf(
  id: string,
  { parameters }: BlockDescription,
  values: Values,
  around: Surroundings,
  change: (values: Values, moving: boolean) => void,
): HTMLElement {
  const { properties, additionalProperties, oneOf } = parameters
  const form = h('div', { class: 'controls' })
  const either = required(oneOf)
  const missing: string[] = []
  const set = (key: string) => (value: Json | undefined, moving?: boolean) => {
    const { [key]: _old, ...rest } = values
    // The order stays, so that the code does not jump around.
    const next = value === undefined ? rest : { ...values, [key]: value }
    values = next
    change(next, moving ?? false)
  }
  const add = (key: string, schema: Values, removable: boolean) => {
    const field: Field = {
      id: `${id}-${key}`,
      key,
      schema,
      value: values[key] ?? schema.default,
      set: set(key),
      around,
    }
    const control = fieldOf(field)
    const { description } = schema
    const text = typeof description === 'string' ? description : ''
    const label = h('label', { for: field.id }, words(key))
    const head = h('div', { class: 'field-head' }, label)
    if (removable)
      head.append(
        button('Remove', () => set(key)(undefined), {
          class: 'quiet',
          'aria-label': `Remove ${words(key)}`,
        }),
      )
    const hint = text && h('p', { class: 'hint', title: text }, firstSentence(text))
    form.append(h('div', { class: 'field' }, head, control, hint))
  }
  if (either.length > 1) {
    const now = either.find((key) => key in values)
    const select = h('select', { id: `${id}-either` })
    for (const key of either) select.add(option(key, words(key), key === now))
    select.addEventListener('change', () => {
      const rest = Object.entries(values).filter(([key]) => !either.includes(key))
      const start = startOf(inside(properties[select.value]), select.value, around)
      change({ [select.value]: start, ...Object.fromEntries(rest) }, false)
    })
    form.append(
      h(
        'div',
        { class: 'field' },
        h('div', { class: 'field-head' }, h('label', { for: select.id }, 'Set')),
        select,
      ),
    )
  }
  for (const [key, schema] of Object.entries(properties)) {
    if (key in values || parameters.required.includes(key) || 'default' in schema)
      add(
        key,
        schema,
        !parameters.required.includes(key) &&
          !either.includes(key) &&
          key in values &&
          !('default' in schema),
      )
    else if (!either.includes(key)) missing.push(key)
  }
  // Limits on columns of the table.
  const columns = additionalProperties === false ? [] : around.columns
  if (additionalProperties !== false)
    for (const key of Object.keys(values))
      if (!(key in properties)) add(key, additionalProperties, true)
  const more = [...missing, ...columns.filter((key) => !(key in values) && !(key in properties))]
  if (more.length) {
    const select = h('select', { 'aria-label': 'Add a setting', class: 'add-setting' })
    select.add(option('', 'Add a setting…', true))
    for (const key of more) select.add(option(key, words(key)))
    select.addEventListener('change', () => {
      const key = select.value
      const schema = properties[key] ?? additionalProperties
      if (schema) set(key)(startOf(schema, key, around))
    })
    form.append(select)
  }
  return form
}
