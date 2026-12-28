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
  const { files, row, each, heading, example, doubts, why, ranges, spellings } = group
  const units = ranges?.map(({ unit, min, max }) => {
    const range = min === undefined ? '' : min === max ? String(min) : `${min} to ${max}`
    return `${range} ${unit}`.trim()
  })
  const asks = (group.alternatives?.length ?? 0) + (group.moreAlternatives ?? 0)
  const more = [
    group.numbered && 'names with other numbers count too',
    why !== 'common' && why !== 'same words' && short(why),
    spellings?.map(({ name, files }) => `${short(name, 32)} in ${files}`).join(', '),
    group.moreSpellings && `${group.moreSpellings} more spellings`,
    asks && `${asks + 1} questions in the job`,
    doubts && `${doubts} not sure`,
  ].filter(Boolean)
  return [
    files,
    each ? `each ${each}` : label(row),
    label(heading),
    `${units?.join(', ') || '-'}${group.moreUnits ? `, ${group.moreUnits} more units` : ''}`,
    `${short(example.file)} p. ${example.page}${example.row ? `, ${label(example.row)}` : ''}: ${short(example.text, 24) || '(empty)'}${example.sure ? '' : ' ?'}`,
    ...(more.length ? [more.join('; ')] : []),
  ].join(' | ')
}

export function namesText(result: TableNames, inputs: readonly string[], output?: string) {
  const { files, totalFiles, pagesPerFile, failed, skipped, filesWithNotes, namesTooLong } = result
  const lines = [
    pagesPerFile
      ? `Sample of ${files}/${totalFiles} PDFs, up to ${pagesPerFile} pages each. Use --all for every file and page.`
      : `All ${files} PDFs, all pages.`,
    'files | row | heading | numbers | example (? is not sure) | more',
  ]
  for (const { phrase, groups, missing, omitted } of result.results) {
    if (phrase) lines.push(`"${short(phrase, 80)}"`)
    for (const group of groups) lines.push(line(group))
    const paths = missing.files.map((name) => short(name)).join(', ')
    const count = missing.count === 1 ? '1 file' : `${missing.count} files`
    const others = missing.count > missing.files.length ? ' and others' : ''
    lines.push(
      `${phrase ? 'No match' : 'No names'} in ${count}${paths ? `: ${paths}${others}` : ''}.${omitted ? ` ${omitted} more ${omitted === 1 ? 'group' : 'groups'}.` : ''}`,
    )
  }
  if (failed || skipped || filesWithNotes || namesTooLong)
    lines.push(
      [
        failed && `${failed} failed`,
        skipped && `${skipped} skipped`,
        filesWithNotes && `${filesWithNotes} with notes, such as pages without words`,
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
        : `Add --output JOB.json to save these questions as a job${more ? `, and${more} for more groups` : ''}. --json gives the full names.`,
    )
    if (output) {
      const other = result.results.flatMap(({ groups }) => groups).find((group) => group.other)
      if (other?.other)
        lines.push(
          `Names with another number, such as "${short(other.other)}", have no question. Add the ones that you need.`,
        )
      for (const { phrase, filesWithMore: count } of result.results)
        if (count)
          lines.push(
            `"${short(phrase, 80)}" has more values in ${count === 1 ? '1 file' : `${count} files`} than the job asks for. It takes the first answer of a file. Give each name that you need a value of its own.`,
          )
      const paths = inputs.map((path) => quoted(fileArgument(path))).join(' ')
      lines.push(
        `purejsimage evidence ${paths} --job ${quoted(fileArgument(output))} --output RESULT`,
      )
    }
  } else lines.push('No job to write. Try fewer words or use --names alone.')
  return escaped(lines.map((text) => text.replace(/\p{Cc}/gu, '�')).join('\n'))
}
