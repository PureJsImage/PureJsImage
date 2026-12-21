import { display, heightMap, type Source, selection, type View } from './model.ts'

export type Language = 'browser' | 'html' | 'node' | 'cli'

// Only these fixed names can appear in executable text. Local files are bindings.
const paths: Partial<Record<Source, string>> = {
  photo: 'old-faithful.jpg',
  jxl: 'jpegxl-animation.jxl',
  hela: 'hela-z.gsf',
  apple: 'square.hdr',
  header: 'square.hdr',
  control: 'square.hdr',
  leica: 'dendrites.lif',
}

function instructions(view: View, language: Language, multiple: boolean) {
  const browser = language === 'browser' || language === 'html'
  const setup =
    language === 'html'
      ? 'Save as index.html beside node_modules in the local build example. Serve this directory on localhost and choose the source files.'
      : browser
        ? `Add <input id="files" type="file"${multiple ? ' multiple' : ''}> to your page. Run this module with a browser bundler, then choose the file${multiple ? 's together' : ''}.`
        : language === 'node'
          ? `Save as example.mjs. Run node example.mjs${view.source === 'local' ? ' with the primary path as argument.' : ' beside the downloaded source.'}`
          : 'Run beside the source with a fresh preview name. Use npx --no-install purejsimage for a local install.'
  const notes = [setup]
  if (view.source === 'local') {
    if (browser && multiple)
      notes.push(
        'Enter the primary file name in <input id="primary"> before choosing files. Include the root folder for a folder selection.',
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

// Include the picker so the example can run before a file has been selected.
function browserExample(
  imports: string,
  body: string[],
  html: boolean,
  multiple: boolean,
  local: boolean,
) {
  const lines = [
    imports,
    '',
    "const picker = document.querySelector('#files')",
    "picker.addEventListener('change', async () => {",
    '  if (!picker.files.length) return',
  ]
  if (!html) return [...lines, ...body.map((line) => line && `  ${line}`), '})'].join('\n')
  const title = local && multiple ? '<label>Primary file name <input id="primary"></label>\n' : ''
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Open a local image</title>
${title}<label>Choose files <input type="file" id="files"${multiple ? ' multiple' : ''}></label>
<div id="result"></div>
<script type="importmap">
{"imports":{"purejsimage/inspect":"./node_modules/purejsimage/dist/inspect/index.js"}}
</script>
<script type="module">
${lines.join('\n')}
  const output = document.querySelector('#result')
  const old = output.querySelector('img')
  if (old) URL.revokeObjectURL(old.src)
  output.replaceChildren()
  picker.disabled = true
  try {
${body.map((line) => line && `    ${line}`).join('\n')}
  } catch (error) {
    output.textContent = error.message
  } finally {
    picker.disabled = false
  }
})

function show(...values) {
  const row = document.createElement('pre')
  row.textContent = values.map(v => JSON.stringify(v, null, 2)).join(' ')
  document.querySelector('#result').append(row)
}
</script>
</html>`
}

export function snippet(view: View, language: Language, inspectOnly = false) {
  const file = paths[view.source]
  const settings = inspectOnly ? undefined : view.preview && view.settings
  const multiple = view.members > 1
  const native = settings ? selection(view, settings) : {}
  const options = settings ? display(settings) : undefined
  const ext = options?.format === 'jpeg' ? 'jpg' : 'png'
  const points = settings?.points ?? []
  const hasPoints = points.length > 0
  const lines: string[] = []
  const binding = instructions(view, language, multiple)
  const start = view.inspection.datasets[0]?.index
  if (language === 'cli') {
    const input = file ?? '--input="$INPUT"'
    if (!settings || !options)
      lines.push(`purejsimage inspect ${input}${start ? ` --dataset ${start}` : ''}`)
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
  const html = language === 'html'
  const browser = language === 'browser' || html
  const log = html ? 'show' : 'console.log'
  const funcs = options ? ['preview'] : ['inspect']
  if (hasPoints) funcs.push('readPoint')
  if (browser && multiple) funcs.push('selectInput')
  if (!browser && options) lines.push("import { writeFile } from 'node:fs/promises'")
  const imports = `import { ${funcs.join(', ')} } from 'purejsimage/inspect${browser ? '' : '/node'}'`
  if (!browser) lines.push(imports, '')
  if (browser) {
    if (multiple) {
      lines.push('const files = [...picker.files]')
      if (file) {
        lines.push(
          `const primary = files.find(f => f.name === '${file}')`,
          `if (!primary) throw new Error('Choose ${file} with its companions')`,
          'const { input, ...source } = selectInput(files, primary.webkitRelativePath || primary.name)',
        )
      } else {
        lines.push(
          "const primary = document.querySelector('#primary').value",
          'const { input, ...source } = selectInput(files, primary)',
        )
      }
    } else lines.push('const [input] = picker.files')
  } else lines.push(`const input = ${file ? `'${file}'` : 'process.argv[2]'}`)
  if (!options) {
    const fields = browser && multiple ? ['...source'] : []
    if (start) fields.push(`dataset: ${start}`)
    const opts = fields.length ? `, { ${fields.join(', ')} }` : ''
    lines.push(`${log}(await inspect(input${opts}))`)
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
    if (html)
      lines.push(
        "const img = document.createElement('img')",
        "img.alt = 'Local preview'",
        "img.style.maxWidth = '100%'",
        'img.src = URL.createObjectURL(new Blob([result.bytes], { type: result.mimeType }))',
        'output.append(img)',
      )
    else if (browser)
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
        `${log}(${name}.value, ${name}.unit, ${name}.valid)`,
      )
    }
    if (heightMap(view) && points.length === 2)
      lines.push(`if (a.valid && b.valid) ${log}((a.value - b.value) * 1e9, 'nm')`)
  }
  const code = browser
    ? browserExample(imports, lines, html, multiple, view.source === 'local')
    : lines.join('\n')
  return { code, binding }
}
