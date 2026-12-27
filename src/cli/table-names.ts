import type { TableNames } from '../cite/folder-names.ts'
import { fileArgument } from '../inspect/commands.ts'
import { quoted } from '../inspect/pdf-hint.ts'
import { escaped } from './escaped.ts'

type Group = TableNames['results'][number]['groups'][number]

function short(text: string, limit = 36) {
  const value = text.replace(/\s+/gu, ' ')
  return value.length > limit
    ? `${Array.from(value)
        .slice(0, limit - 1)
        .join('')}…`
    : value
}

const label = (name?: string | readonly string[]) =>
  name ? short(typeof name === 'string' ? name : name.join(' > ')) : '-'

function line(group: Group) {
  const { files, row, heading, example, doubts, why, ranges, spellings } = group
  const units = ranges?.map(({ unit, min, max }) => {
    const range = min === undefined ? '' : min === max ? String(min) : `${min}..${max}`
    return `${range} ${unit || '?'}`.trim()
  })
  return [
    `${files}|${label(row)}|${label(heading)}`,
    units?.join(', ') ?? '-',
    group.moreUnits && `+${group.moreUnits} units`,
    doubts && `?${doubts}`,
    group.numbered && 'numbered',
    why !== 'common' && why !== 'same words' && short(why),
    spellings?.map(({ name, files }) => `${short(name, 32)} ×${files}`).join(', '),
    group.moreSpellings && `+${group.moreSpellings} spellings`,
    group.alternatives &&
      `+${group.alternatives.length} ${group.alternatives.length === 1 ? 'ask' : 'asks'}`,
    group.moreAlternatives && `${group.moreAlternatives} asks omitted`,
    `${short(example.file)} p${example.page} ${short(example.text, 16) || '(empty)'}${example.sure ? '' : ' ?'}`,
  ]
    .filter(Boolean)
    .join('|')
}

export function namesText(result: TableNames, inputs: readonly string[], output?: string) {
  const { files, totalFiles, pagesPerFile, failed, skipped, filesWithNotes, namesTooLong } = result
  const lines = [
    pagesPerFile
      ? `Sample of ${files}/${totalFiles} PDFs, up to ${pagesPerFile} pages each. Use --all for every file and page.`
      : `All ${files} PDFs, all pages.`,
    'Files|Row|Heading|Range (all)|?Doubts|Example',
  ]
  for (const { phrase, groups, missing, omitted } of result.results) {
    if (phrase) lines.push(short(phrase, 80))
    for (const group of groups) lines.push(line(group))
    const paths = missing.files.map((name) => short(name)).join(', ')
    const count = missing.count === 1 ? '1 file' : `${missing.count} files`
    lines.push(
      `No match in ${count}${paths ? ` (${paths})` : ''}.${omitted ? ` ${omitted} more groups.` : ''}`,
    )
  }
  if (failed || skipped || filesWithNotes || namesTooLong)
    lines.push(
      [
        failed && `${failed} failed`,
        skipped && `${skipped} skipped`,
        filesWithNotes && `${filesWithNotes} with notes`,
        namesTooLong && `${namesTooLong} names too long`,
      ]
        .filter(Boolean)
        .join(', '),
    )
  if (result.draft) {
    const more = result.results.some(({ omitted }) => omitted) ? ' --max-names 100' : ''
    lines.push(
      output
        ? `Check the job before running it.${more ? ` More groups with${more}.` : ''}`
        : `Check --json${more}.`,
    )
    if (output) {
      const paths = inputs.map((path) => quoted(fileArgument(path))).join(' ')
      lines.push(
        `purejsimage evidence ${paths} --job ${quoted(fileArgument(output))} --output RESULT`,
      )
    } else lines.push('Save --output JOB.json.')
  } else lines.push('No job to write. Try fewer words or use --names alone.')
  return escaped(lines.map((text) => text.replace(/\p{Cc}/gu, '�')).join('\n'))
}
