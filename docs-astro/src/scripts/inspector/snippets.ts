import { display, heightMap, type Source, selection, type View } from './model.ts'

export type Language = 'browser' | 'node' | 'cli'

// Only these fixed names can appear in executable text. Local files are bindings.
const paths: Partial<Record<Source, string>> = {
  photo: 'old-faithful.jpg',
  hela: 'hela-z.gsf',
  apple: 'square.hdr',
  header: 'square.hdr',
  control: 'square.hdr',
  leica: 'dendrites.lif',
}

function instructions(view: View, language: Language, multiple: boolean) {
  const browser = language === 'browser'
  const setup = browser
    ? `Use a browser module with a bundler. Choose the file${multiple ? 's together' : ''} in a file input with id="files" before running.`
    : language === 'node'
      ? `Save as example.mjs. Run node example.mjs${view.source === 'local' ? ' with the primary path as argument.' : ' beside the downloaded source.'}`
      : 'Run beside the source with a fresh preview name. Use npx --no-install purejsimage for a local install.'
  const notes = [setup]
  if (view.source === 'local') {
    if (browser && multiple)
      notes.push(
        'Set the text field #primary to the exact relative name, including the selected folder.',
      )
    if (language === 'cli') notes.push('Set INPUT to the local primary path.')
  }
  if (view.source === 'leica') notes.push('Decompress the sample first to get dendrites.lif.')
  if (view.source === 'apple') notes.push('Keep square.hdr and square.bin together.')
  if (view.source === 'header' || view.source === 'control')
    notes.push('Choose only the header to reproduce the missing data result.')
  if (view.source === 'local' && !browser && multiple)
    notes.push('Keep the matching companions beside the primary.')
  return notes.join(' ')
}

export function snippet(view: View, language: Language) {
  const file = paths[view.source]
  const settings = view.preview && view.settings
  const multiple = view.members > 1
  const native = settings ? selection(view, settings) : {}
  const options = settings ? display(settings) : undefined
  const ext = options?.format === 'jpeg' ? 'jpg' : 'png'
  const points = settings?.points ?? []
  const hasPoints = points.length > 0
  const lines: string[] = []
  const binding = instructions(view, language, multiple)
  if (language === 'cli') {
    const input = file ?? '--input="$INPUT"'
    if (!settings || !options) lines.push(`purejsimage inspect ${input}`)
    else {
      const flags = [
        native.dataset !== undefined ? ` --dataset ${native.dataset}` : '',
        native.level !== undefined ? ` --level ${native.level}` : '',
        native.frame !== undefined ? ` --frame ${native.frame}` : '',
        ...Object.entries(native.at ?? {}).map(([axis, n]) => ` --at ${axis}=${n}`),
      ].join('')
      const colors = options.palette ? ` --palette ${options.palette}` : ''
      lines.push(
        `purejsimage preview ${input}${flags} --width ${options.width} --height ${options.height}${colors} --output preview.${ext}`,
      )
      for (const { x, y } of points)
        lines.push(`purejsimage extract ${input}${flags} --point ${x},${y}`)
    }
    return { code: lines.join('\n'), binding }
  }
  const browser = language === 'browser'
  const funcs = options ? ['preview'] : ['inspect']
  if (hasPoints) funcs.push('readPoint')
  if (browser && multiple) funcs.push('selectInput')
  if (!browser && options) lines.push("import { writeFile } from 'node:fs/promises'")
  lines.push(
    `import { ${funcs.join(', ')} } from 'purejsimage/inspect${browser ? '' : '/node'}'`,
    '',
  )
  if (browser) {
    if (multiple) {
      lines.push("const files = [...document.querySelector('#files').files]")
      if (file) {
        lines.push(
          `const primary = files.find(f => f.name === '${file}')`,
          'const { input, ...source } = selectInput(files, primary.webkitRelativePath || primary.name)',
        )
      } else {
        lines.push(
          "const primary = document.querySelector('#primary').value",
          'const { input, ...source } = selectInput(files, primary)',
        )
      }
    } else lines.push("const [input] = document.querySelector('#files').files")
  } else lines.push(`const input = ${file ? `'${file}'` : 'process.argv[2]'}`)
  if (!options) {
    lines.push(`console.log(await inspect(input${browser && multiple ? ', source' : ''}))`)
  } else {
    const shared: string[] = []
    if (browser && multiple) shared.push('...source')
    if (native.dataset !== undefined) shared.push(`dataset: ${native.dataset}`)
    if (native.level !== undefined) shared.push(`level: ${native.level}`)
    if (native.frame !== undefined) shared.push(`frame: ${native.frame}`)
    if (native.at) {
      const axes = Object.entries(native.at).map(
        ([key, index]) => `${JSON.stringify(key)}: ${index}`,
      )
      shared.push(`at: { ${axes.join(', ')} }`)
    }
    const plane = hasPoints && shared.length > 0
    if (plane) lines.push(`const plane = { ${shared.join(', ')} }`)
    const args = plane ? ['...plane'] : shared
    args.push(`width: ${options.width}`, `height: ${options.height}`, `format: '${options.format}'`)
    if (options.palette) args.push(`palette: '${options.palette}'`)
    lines.push('const result = await preview(input, {', `  ${args.join(', ')}`, '})')
    if (browser)
      lines.push(
        `const file = new File([result.bytes], 'preview.${ext}', { type: result.mimeType })`,
        'console.log(file, result.width, result.height)',
      )
    else lines.push(`await writeFile('preview.${ext}', result.bytes, { flag: 'wx' })`)
    if (hasPoints) lines.push('')
    for (const [i, { x, y }] of points.entries()) {
      const name = i ? 'b' : 'a'
      lines.push(
        `const ${name} = await readPoint(input, { ${plane ? '...plane, ' : ''}x: ${x}, y: ${y} })`,
        `console.log(${name}.value, ${name}.unit, ${name}.valid)`,
      )
    }
    if (heightMap(view) && points.length === 2)
      lines.push("if (a.valid && b.valid) console.log((a.value - b.value) * 1e9, 'nm')")
  }
  return { code: lines.join('\n'), binding }
}
