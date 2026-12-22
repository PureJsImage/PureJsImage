// The program of the page, and the texts that people copy. Nothing here runs a program.
export type Json = null | boolean | number | string | readonly Json[] | Values
export interface Values {
  readonly [key: string]: Json
}

export interface Step {
  readonly block: string
  readonly values: Values
  readonly name?: string
}

/** What to read from the file, and what to do with it. */
export interface Program {
  readonly open: Values
  readonly steps: readonly Step[]
  readonly outputs?: Values
}

export const emptyProgram: Program = { open: {}, steps: [] }

export const isValues = (value: unknown): value is Values =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Deeper values than any program has. They would only slow the page down. */
const deepest = 12

/** Plain JSON values of a limited depth, or an error. */
function plain(value: unknown, depth = 0): Json {
  if (depth > deepest) throw new Error('This program is nested too deeply.')
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (Array.isArray(value)) return value.map((item) => plain(item, depth + 1))
  if (isValues(value)) return plainValues(value, depth)
  throw new Error('A program holds only JSON values.')
}
/** The same values, when they are JSON of a limited depth. */
export const plainValues = (value: Values, depth = 0): Values =>
  Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item, depth + 1)]))

const mostSteps = 100

/** Read a program from JSON. The engine checks the blocks and their values later. */
export function fromJson(value: unknown): Program {
  if (!isValues(value)) throw new Error('A program is an object, such as { "steps": [] }.')
  const { version = 1, open = {}, steps, outputs } = value
  if (version !== 1) throw new Error(`Program version ${JSON.stringify(version)} is not supported.`)
  if (!Array.isArray(steps)) throw new Error('This program has no list of "steps".')
  if (steps.length > mostSteps) throw new Error(`Use at most ${mostSteps} steps.`)
  if (!isValues(open)) throw new Error('"open" must be an object.')
  if (outputs !== undefined && !isValues(outputs)) throw new Error('"outputs" must be an object.')
  return {
    open: plainValues(open),
    steps: steps.map((step: unknown, i): Step => {
      const keys = isValues(step) ? Object.keys(step).filter((key) => key !== 'name') : []
      const [block] = keys
      if (!isValues(step) || !block || keys.length !== 1)
        throw new Error(`Step ${i + 1} must name one block, such as { "gray": {} }.`)
      const { [block]: values = {}, name } = step
      if (!isValues(values)) throw new Error(`The values of step ${i + 1} must be an object.`)
      if (name !== undefined && typeof name !== 'string')
        throw new Error(`The name of step ${i + 1} must be text.`)
      return { block, values: plainValues(values), ...(name ? { name } : {}) }
    }),
    ...(outputs ? { outputs: plainValues(outputs) } : {}),
  }
}

export function toJson({ open, steps, outputs }: Program, library?: string) {
  return {
    version: 1 as const,
    ...(library ? { library } : {}),
    ...(Object.keys(open).length ? { open } : {}),
    steps: steps.map(({ block, values, name }) => ({ [block]: values, ...(name ? { name } : {}) })),
    ...(outputs ? { outputs } : {}),
  }
}

const inBraces = (entries: readonly string[]) =>
  entries.length ? `{ ${entries.join(', ')} }` : '{}'

const spaced = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(spaced).join(', ')}]`
  if (!isValues(value)) return JSON.stringify(value)
  return inBraces(
    Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${spaced(item)}`),
  )
}

/** JSON with one step on each line. */
export function jsonText(program: ReturnType<typeof toJson>): string {
  const lines = Object.entries(program).map(([key, value]) => {
    if (key !== 'steps' || !Array.isArray(value) || !value.length)
      return `  "${key}": ${spaced(value)}`
    return `  "steps": [\n${value.map((step) => `    ${spaced(step)}`).join(',\n')}\n  ]`
  })
  return `{\n${lines.join(',\n')}\n}`
}

const isWord = (name: string) => /^[a-z_$][\w$]*$/iu.test(name)

/** A value as JavaScript. */
export function literal(value: unknown): string {
  if (typeof value === 'string')
    return `'${JSON.stringify(value).slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'")}'`
  if (Array.isArray(value)) return `[${value.map(literal).join(', ')}]`
  if (!isValues(value)) return String(value)
  const keyOf = (key: string) =>
    // Written plainly, this key would set the prototype.
    key === '__proto__' ? "['__proto__']" : isWord(key) ? key : literal(key)
  return inBraces(Object.entries(value).map(([key, item]) => `${keyOf(key)}: ${literal(item)}`))
}

/** The steps as a chain, one on each line. */
function chain(steps: readonly Step[]) {
  return steps.map(({ block, values, name }) => {
    const call = isWord(block) ? `.${block}` : `[${literal(block)}]`
    const parameters = Object.keys(values).length ? literal(values) : ''
    return `  ${call}(${parameters})${name ? `.as(${literal(name)})` : ''}`
  })
}

/** Steps as they stand in JSON, written as a chain. */
export const chainText = (steps: readonly Values[]) => chain(fromJson({ steps }).steps).join('\n')

/** What the page asks for besides the picture. */
export interface Wants {
  /** The steps measure something. */
  readonly table: boolean
  /** The output panel is in use. */
  readonly recipe?: Values
  /** Files of the program besides the first one, by name. */
  readonly inputs?: readonly string[]
  /** Names of files that belong to the first one, such as a header and its data. */
  readonly companions?: readonly string[]
  readonly name: string
}

export type Language = 'browser' | 'html' | 'node' | 'json' | 'command'
export const languages: Readonly<Record<Language, string>> = {
  browser: 'Browser',
  html: 'HTML page',
  node: 'Node.js',
  json: 'JSON',
  command: 'Command',
}

const endings: Readonly<Record<string, string>> = {
  jpeg: 'jpg',
  tiff: 'tif',
  cog: 'tif',
  'ome-tiff': 'ome.tif',
  'ome-zarr': 'zarr.zip',
}
export const endingOf = (format: unknown) =>
  typeof format === 'string' ? (endings[format] ?? format) : 'png'

/** The recipe that `convert` takes for this program. */
function recipeOf({ open, steps }: Program, recipe: Values) {
  return steps.length ? recipe : { ...open, ...recipe }
}

/** The variable that holds another file. */
const variableOf = (id: string, i: number) => (isWord(id) && id !== 'file' ? id : `other${i + 1}`)

const inputName = (id: string) => (id.includes('.') ? id : `${id}.tif`)

/** One entry of `inputs`. */
function inputOf(id: string, i: number, node: boolean) {
  if (node) return `${isWord(id) ? id : literal(id)}: ${literal(inputName(id))}`
  const variable = variableOf(id, i)
  return id === variable ? id : `${literal(id)}: ${variable}`
}

/** The statements between the imports and the results. */
function body(program: Program, wants: Wants, node: boolean) {
  const { open, steps, outputs } = program
  const { recipe, table, inputs = [], companions = [], name } = wants
  const input = node ? literal(name) : 'file'
  const options: string[] = []
  if (Object.keys(open).length && (steps.length || !recipe))
    options.push(literal(open).slice(2, -2))
  if (!node && companions.length) options.push('companions')
  const second = options.length ? `, { ${options.join(', ')} }` : ''
  const names: string[] = []
  const lines: string[] = []
  if (!steps.length && recipe && !outputs) {
    names.push('convert')
    const more = !node && companions.length ? ', { companions }' : ''
    lines.push(
      `const picture = await convert(${input}, ${literal(recipeOf(program, recipe))}${more})`,
    )
    return { names, lines }
  }
  if (outputs || inputs.length) {
    names.push('run')
    const others = inputs.length
      ? `, { inputs: { ${inputs.map((id, i) => inputOf(id, i, node)).join(', ')} } }`
      : ''
    const text = jsonText(toJson(program))
    lines.push(`const program = ${text}`, `const image = run(${input}, program${others})`)
  } else {
    names.push('openImage')
    lines.push(`const image = openImage(${input}${second})`, ...chain(steps))
  }
  lines.push('')
  if (outputs) {
    lines.push('const results = await image.results()')
    return { names, lines }
  }
  if (!steps.length && !recipe) {
    lines.push('const picture = await image.file()')
    return { names, lines }
  }
  const file = recipe ? `convert(image, ${literal(recipe)})` : "image.file({ format: 'webp' })"
  if (recipe) names.unshift('convert')
  if (table)
    lines.push(
      'const [table, picture] = await Promise.all([',
      '  image.table(),',
      `  ${file},`,
      '])',
      'console.log(table.report)',
    )
  else lines.push(`const picture = await ${file}`)
  return { names, lines }
}

const from = (names: readonly string[]) => `import { ${names.join(', ')} } from 'purejsimage'`

export function browserText(program: Program, wants: Wants): string {
  const { names, lines } = body(program, wants, false)
  const { companions = [], inputs = [] } = wants
  const files = ['file', ...inputs.map(variableOf)]
  const note = companions.length
    ? '// file and companions are File objects. Choose them together.'
    : inputs.length
      ? `// ${files.slice(0, -1).join(', ')} and ${files.at(-1)} are File, Blob or URL objects`
      : '// file is a File, a Blob or a URL'
  return [
    from(names),
    '',
    note,
    ...lines,
    program.outputs
      ? 'console.log(results)'
      : 'const url = URL.createObjectURL(new Blob([picture.bytes], { type: picture.mimeType }))',
  ].join('\n')
}

const formatOf = (output: Json | undefined) => (isValues(output) ? output.format : undefined)

export function nodeText(program: Program, wants: Wants): string {
  const { names, lines } = body(program, wants, true)
  const { outputs, steps } = program
  const write = (name: string, format: unknown, bytes: string) =>
    `await writeFile(${literal(`${name}.${endingOf(format)}`)}, ${bytes})`
  const writes = outputs
    ? Object.entries(outputs).map(([name, output]) =>
        write(
          name,
          formatOf(output),
          `results${isWord(name) ? `.${name}` : `[${literal(name)}]`}.bytes`,
        ),
      )
    : [
        write(
          'picture',
          wants.recipe ? wants.recipe.format : steps.length ? 'webp' : 'png',
          'picture.bytes',
        ),
      ]
  const imports = ["import { writeFile } from 'node:fs/promises'", from(names)]
  return [...imports, '', ...lines, ...writes].join('\n')
}

const escaped = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

export function htmlText(program: Program, wants: Wants): string {
  const { names, lines } = body(program, wants, false)
  const { companions = [], inputs = [] } = wants
  const { outputs } = program
  const shown = [
    ...lines.filter((line) => !line.startsWith('console.log')),
    ...(wants.table && !outputs ? ['text.textContent = table.report'] : []),
    ...(outputs
      ? ['text.textContent = Object.keys(results).join()']
      : [
          "document.querySelector('#picture').src =",
          '  URL.createObjectURL(new Blob([picture.bytes], { type: picture.mimeType }))',
        ]),
  ]
  // A value of the program must not end the script.
  const script = shown.map((line) => line && `    ${line.replaceAll('\n', '\n    ')}`).join('\n')
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Image program</title>
<label>Choose a file <input type="file" id="files"${companions.length ? ' multiple' : ''}></label>${inputs.map((id, i) => `\n<label>${escaped(id)} <input type="file" id="other-${i + 1}"></label>`).join('')}
<pre id="text"></pre>
<img id="picture" alt="Result" style="max-width: 100%">
<script type="importmap">
{ "imports": { "purejsimage": "./node_modules/purejsimage/dist/browser.js" } }
</script>
<script type="module">
${from(names)}

const text = document.querySelector('#text')
document.querySelector('#files').addEventListener('change', async ({ target }) => {
  const [file${companions.length ? ', ...companions' : ''}] = target.files
  if (!file) return
${inputs.map((id, i) => `  const [${variableOf(id, i)}] = document.querySelector('#other-${i + 1}').files\n`).join('')}  text.textContent = ''
  try {
${script.replaceAll('</', '<\\/')}
  } catch (error) {
    text.textContent = error.message
  }
})
</script>
</html>`
}

const quoted = (text: string) =>
  /^[\w./=,-]+$/u.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`
/** A file name that starts with a dash is not a flag. */
const quotedFile = (name: string) => quoted(name.startsWith('-') ? `./${name}` : name)

const flagOf = (key: string) => key.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)

/** The fields of a recipe as flags. */
function flags(recipe: Values) {
  return Object.entries(recipe).flatMap(([key, value]) => {
    if (value === true) return [`--${flagOf(key)}`]
    if (value === false) return []
    if (key === 'at' && isValues(value))
      return Object.entries(value).map(([axis, index]) => `--at ${quoted(axis)}=${index}`)
    if (key === 'region' && isValues(value))
      return [`--region ${value.x},${value.y},${value.width},${value.height}`]
    if (Array.isArray(value)) return [`--${flagOf(key)} ${quoted(value.join(','))}`]
    return [`--${flagOf(key)} ${quoted(String(value))}`]
  })
}

export function commandText(program: Program, wants: Wants): string {
  const { recipe, table, name, inputs = [] } = wants
  const { outputs } = program
  const file = quotedFile(name)
  if (!program.steps.length && !outputs) {
    const { format, accept, ...rest } = recipeOf(program, recipe ?? {})
    const output = `result.${endingOf(format ?? (Array.isArray(accept) ? accept[0] : 'webp'))}`
    const parts = [output, ...flags(accept ? { ...rest, accept } : rest)]
    return `npx purejsimage convert ${file} ${parts.join(' ')}`
  }
  // A size belongs to convert(), not to a program output.
  if (!outputs && recipe && ('width' in recipe || 'height' in recipe || 'maxPixels' in recipe))
    return `node --input-type=module <<'JS'\n${nodeText(program, wants)}\nJS`
  const picture = recipe ?? { format: 'webp' }
  const picked = outputs ?? {
    ...(table ? { table: { format: 'csv' } } : {}),
    picture,
  }
  const out = Object.entries(picked).map(([id, item]) => {
    const ending = endingOf(formatOf(item))
    return `--out ${quoted(`${id}=${id}.${ending}`)}`
  })
  const files = inputs.map((id) => `--input ${quoted(`${id}=${inputName(id)}`)}`)
  const saved = !outputs && recipe ? { ...program, outputs: picked } : program
  return [
    "cat > program.json <<'JSON'",
    jsonText(toJson(saved)),
    'JSON',
    `npx purejsimage run program.json ${file} ${[...files, ...out].join(' ')}`,
  ].join('\n')
}

export function textOf(language: Language, program: Program, wants: Wants, library?: string) {
  if (language === 'json') {
    const { recipe } = wants
    return recipe && !program.steps.length && !program.outputs
      ? JSON.stringify(recipeOf(program, recipe), null, 2)
      : jsonText(toJson(program, library))
  }
  if (language === 'command') return commandText(program, wants)
  if (language === 'html') return htmlText(program, wants)
  return language === 'node' ? nodeText(program, wants) : browserText(program, wants)
}

export interface Pixel {
  readonly x: number
  readonly y: number
}

/** How to read the facts of a file, and the values at some points. */
export function factsText(
  language: Exclude<Language, 'json'>,
  { open: { stored, ...open } }: Program,
  { name, companions = [] }: Wants,
  points: readonly Pixel[],
): string {
  if (language === 'command') {
    const file = quotedFile(name)
    const selection = flags(open)
    return [
      `npx purejsimage inspect ${file}`,
      ...points.map(({ x, y }) =>
        ['npx purejsimage extract', file, ...selection, `--point ${x},${y}`].join(' '),
      ),
    ].join('\n')
  }
  const node = language === 'node'
  const input = node ? literal(name) : 'file'
  const more = !node && companions.length ? ['companions'] : []
  const plane = Object.keys(open).length ? [literal(open).slice(2, -2)] : []
  const options = (parts: readonly string[]) => (parts.length ? `, { ${parts.join(', ')} }` : '')
  const show = language === 'html' ? 'show' : 'console.log'
  const imports = [
    from(['inspect']),
    ...(points.length
      ? [`import { readPoint } from 'purejsimage/inspect${node ? '/node' : ''}'`]
      : []),
  ]
  const lines = [
    `${show}(await inspect(${input}${options(more)}))`,
    ...points.flatMap(({ x, y }, i) => {
      const id = 'ab'[i] ?? `p${i}`
      return [
        `const ${id} = await readPoint(${input}${options([...plane, ...more, `x: ${x}`, `y: ${y}`])})`,
        stored
          ? `${show}(${id}.valid ? ${id}.value : 'no data')`
          : `${show}(${id}.valid ? ${id}.described ?? ${id}.value : 'no data', ${id}.conversion?.unit ?? ${id}.unit)`,
      ]
    }),
  ]
  if (language !== 'html')
    return [
      ...imports,
      '',
      ...(node
        ? []
        : [
            companions.length
              ? '// file and companions are File objects. Choose them together.'
              : '// file is a File, a Blob or a URL',
          ]),
      ...lines,
    ].join('\n')
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Facts of an image file</title>
<label>Choose a file <input type="file" id="files"${companions.length ? ' multiple' : ''}></label>
<pre id="text"></pre>
<script type="importmap">
{
  "imports": {
    "purejsimage": "./node_modules/purejsimage/dist/browser.js",
    "purejsimage/inspect": "./node_modules/purejsimage/dist/inspect/index.js"
  }
}
</script>
<script type="module">
${imports.join('\n')}

const text = document.querySelector('#text')
const show = (...values) =>
  text.append(values.map((value) => JSON.stringify(value, null, 2)).join(' '), '\\n')
document.querySelector('#files').addEventListener('change', async ({ target }) => {
  const [file${companions.length ? ', ...companions' : ''}] = target.files
  if (!file) return
  text.textContent = ''
  try {
${lines
  .map((line) => `    ${line}`)
  .join('\n')
  .replaceAll('</', '<\\/')}
  } catch (error) {
    text.textContent = error.message
  }
})
</script>
</html>`
}
