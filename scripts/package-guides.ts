/** One runnable example from a guide. */
export interface GuideProgram {
  readonly name: string
  readonly language: 'js' | 'ts'
  readonly code: string
  /** Lines that the comments after `console.log(...)` promise. */
  readonly output: readonly string[]
}

const fences = (markdown: string) =>
  [...markdown.matchAll(/^```([^\n]*)\n(.*?)^```$/gmsu)].map(([, info = '', code = '']) => ({
    info,
    code,
  }))

/** Join each `js continued` example to the program before it. */
export function guidePrograms(name: string, markdown: string): GuideProgram[] {
  const programs: { language: 'js' | 'ts'; code: string }[] = []
  for (const { info, code } of fences(markdown)) {
    const [language, mode] = info.split(' ')
    if (language !== 'js' && language !== 'ts') continue
    const previous = programs.at(-1)
    if (mode === 'continued' && previous) previous.code += code
    else programs.push({ language, code })
  }
  return programs.map((program, index) => ({
    ...program,
    name: `${name} example ${index + 1}`,
    output: [...program.code.matchAll(/console\.log\(.*\) \/\/ (.+)$/gmu)].flatMap(([, line]) =>
      line && !line.includes('...') ? [line] : [],
    ),
  }))
}

/** The arguments of each `npx purejsimage` command in the shell examples. */
export const guideCommands = (markdown: string): string[][] =>
  fences(markdown)
    .filter(({ info }) => info === 'sh')
    .flatMap(({ code }) => [...code.matchAll(/^npx purejsimage (.+)$/gmu)])
    .map(([, line = '']) => line.split(' '))

/** The anchor that GitHub gives to a heading. */
const anchor = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replaceAll(' ', '-')

export function anchors(markdown: string): Set<string> {
  const text = markdown.replace(/^```.*?^```$/gmsu, '')
  return new Set([
    ...[...text.matchAll(/^#+ (.+)$/gmu)].map(([, heading = '']) =>
      anchor(heading.replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')),
    ),
    ...[...text.matchAll(/<a id="([^"]+)"/gu)].map(([, id = '']) => id),
  ])
}

/** Link targets inside the package, without web addresses. */
export function relativeLinks(markdown: string): string[] {
  const text = markdown.replace(/^```.*?^```$/gmsu, '').replace(/`[^`\n]*`/gu, '')
  return [...text.matchAll(/\]\(([^)\s]+)\)|(?:href|src|srcset)="([^"]+)"/gu)]
    .map(([, link, attribute]) => link ?? attribute ?? '')
    .filter((link) => !/^[a-z]+:/iu.test(link))
}
