import { basics } from './basics.ts'
import { creators } from './creators.ts'
import { maps, medical } from './domains.ts'
import { editing } from './editing.ts'
import { encoders } from './encoders.ts'
import { formats } from './formats.ts'
import { geometry } from './geometry.ts'
import { helpers } from './helpers.ts'
import { integrations } from './integrations.ts'
import { io } from './io.ts'
import { introduction, science, upcoming } from './overview.ts'
import { pixels } from './pixels.ts'
import { methodPrograms, playgroundLink } from './playground.ts'
import { production } from './production.ts'
import { scientific } from './scientific.ts'
import { start } from './start.ts'
import type { Chapter, Method } from './types.ts'
import { docsVersion, previousVersion, versionPath } from './version.ts'
import { workflows } from './workflows.ts'

export { docsVersion, versionPath }
export const nodeSetup = 'Use Node.js 26 LTS for new projects. Node.js 22 and 24 also work.'
export const sample = '/assets/readme/whole-slide-viewer.jpg'
export const lake = '/fixtures/exif/orientation-1.jpg'
export const site = 'https://purejsimage.com'
export const docsUrl = (path: string) => new URL(path, site).href
export const methodUrl = (id: string) => `/docs/api/${id}/`

export const methodGroups = [
  { label: 'One call for a file', items: start },
  { label: 'One function in one file', items: creators },
  { label: 'Input and metadata', items: io.filter((item) => !item.id.startsWith('to-')) },
  { label: 'Resize and transform', items: geometry },
  { label: 'Pixels and effects', items: pixels },
  { label: 'Encoding', items: [...encoders, ...formats] },
  { label: 'Output', items: io.filter((item) => item.id.startsWith('to-')) },
  { label: 'Image helpers', items: helpers },
  { label: 'Editing and output', items: editing },
  { label: 'Scientific files', items: scientific },
]
export const methods = methodGroups.flatMap((group) => group.items)
export function methodById(id: string): Method {
  const method = methods.find((item) => item.id === id)
  if (!method) throw new Error(`Missing method ${id}`)
  return method
}
export const sourceUrl = (method: Method) =>
  `https://github.com/PureJsImage/PureJsImage/blob/${method.unreleased ? 'main' : `v${docsVersion}`}/${method.source}`

const api: Chapter = {
  id: 'api',
  title: 'API reference',
  summary:
    'Start with `convert()`, `inspect()` or `openImage()`. They find the codec or reader by themselves. The other methods open a file with the codecs you register. Each page has the options, defaults, return value and a complete example.',
  sections: [
    ...methodGroups.map(({ label, items }) => ({
      id: label.toLowerCase().replaceAll(' ', '-'),
      title: label,
      text: '',
      links: items.map(({ id, name, summary }) => ({
        href: methodUrl(id),
        label: `${name}()`,
        summary,
      })),
    })),
    {
      id: 'measurements',
      title: 'Scientific measurements',
      text: 'Use the measurement API or CLI to inspect local files, save results and verify a calculation.',
      links: [
        { href: '/api/#entry-measurements', label: 'Measurement and stack writer imports' },
        { href: '/scientific/measurements/', label: 'Inspect a file, plan a job and verify it' },
      ],
    },
  ],
  related: [],
}

const agents: Chapter = {
  id: 'agents',
  title: 'Documentation for AI agents',
  summary:
    'Set up Codex, Claude Code or another coding agent for images. In an existing project, run `npm ls purejsimage` first and use the docs of that version.',
  sections: [
    {
      id: 'package',
      title: 'Read the guide in the package',
      text: 'From 0.29.0 on, start with `node_modules/purejsimage/AGENTS.md`. It has the shortest calls and always matches the installed version. `docs/index.md` beside it lists every block, option and format. Older versions do not have these files.',
      links: [
        {
          href: `https://unpkg.com/purejsimage@${docsVersion}/AGENTS.md`,
          label: `The same guide for ${docsVersion} on unpkg`,
        },
        { href: '/convert/', label: 'Convert, resize or shrink an image' },
        { href: '/docs/blocks.md', label: 'Count and measure objects' },
      ],
    },
    {
      id: 'skill',
      title: 'Set up your coding agent',
      text: 'An agent sees `purejsimage` in `package.json` and seldom looks inside. Point it to the guide with a line, a skill or a prompt. The library is a separate install: `npm install purejsimage`.',
      copies: [
        {
          id: 'project-note',
          title: 'One line, if PureJsImage is your default for images',
          text: 'Put this line in the `AGENTS.md` of your project for Codex and other agents, or in `CLAUDE.md` for Claude Code. With version 0.31.0 or newer, `npx purejsimage setup` adds it to the files that your project has. The agent then reads the guide of the installed version before it writes image code. It gets the line in every session, so it can also read the guide in a task that does not need it.',
          label: 'AGENTS.md or CLAUDE.md',
          copy: 'For images, use purejsimage and read node_modules/purejsimage/AGENTS.md first.',
          links: [{ href: '/agent-benchmarks/', label: 'Our tests with and without this line' }],
        },
        {
          id: 'agent-skill',
          title: 'Skills, if only some tasks need them',
          text: 'The agent opens a skill when a task fits its description. Choose this if your project already has an image pipeline that works, because the skills tell the agent to keep it. Run this in your project and choose your coding agent. It installs three skills. One is for photos, uploads, unknown files, counting objects and the original values of scientific files. One finds copies and crops and lists what changed between two pictures. One takes figures, pages and stored words out of PDF files. The last two need version 0.30.0 or newer. If you have skill 0.1.0, run the command again to get all three.',
          label: 'Terminal',
          copy: 'npx skills add PureJsImage/skills',
          links: [
            {
              href: 'https://github.com/PureJsImage/skills',
              label: 'What the skills say, and how to install, update or remove them',
            },
          ],
        },
        {
          id: 'agent-prompt',
          title: 'A prompt, for one task',
          text: 'Paste this into your agent in a project with PureJsImage. Change the file name and the limit.',
          label: 'Prompt for an upload',
          copy: 'Check the installed PureJsImage guide. Make an upright WebP copy of photo.jpg for upload, at most 100,000 bytes. Keep the original and check the result.',
          links: [
            { href: '/compress-image-before-upload/', label: 'Try a byte limit in the browser' },
          ],
        },
        {
          id: 'agent-find',
          title: 'A prompt to find a picture in photos and PDFs',
          text: 'This one needs version 0.30.0 or newer. Save the three sample files in your project first.',
          label: 'Prompt to find a picture',
          copy: 'Check the installed PureJsImage guide. Find crop.jpg in galaxy.jpg and the figures of paper.pdf. Save a new detail image for each match. Report the source, figure if applicable, and pixel box. Flag anything you couldn’t check. Leave the originals alone.',
          links: [
            { href: '/assets/readme/hubble-galaxy.jpg', label: 'Save as galaxy.jpg' },
            { href: '/demo-data/app/copies/paper.pdf', label: 'Save paper.pdf' },
            { href: '/demo-data/app/copies/crop.jpg', label: 'Save crop.jpg' },
          ],
        },
      ],
    },
    {
      id: 'versions',
      title: 'Check the package version',
      text: `These recipes use \`purejsimage@${docsVersion}\`. For older versions look for \`/docs/v/<version>/index.json\` or check the installed types. Main can be ahead of npm.`,
      links: [
        { href: `${versionPath}index.json`, label: `${docsVersion} signatures and defaults` },
        { href: `${versionPath}api.md`, label: `${docsVersion} methods (Markdown)` },
        { href: `/docs/v/${previousVersion}/index.json`, label: `${previousVersion} reference` },
      ],
    },
    {
      id: 'run',
      title: 'Run one example',
      text: "For a size, format or byte limit call `convert(file, { format, width, maxBytes })` from `purejsimage`. To count or measure objects call `openImage(file)`. With version 0.30.0 or newer, `findCopies` finds a picture in files and PDFs, `openImage(after).compare({ with: before, align: 'auto' })` shows what changed, and `openPdfPages` from `purejsimage/pdf-pages` draws a PDF page and reads its words. For other edits import `createImageLibrary` from `purejsimage` for Node.js paths or buffers, or `purejsimage/browser` for a File or Blob. In the browser, use a bundler, or an import map that points `purejsimage/` at unpkg when you can only write one HTML file. Register `jpegCodec` from `purejsimage/codecs/jpeg` for JPEGs.",
      links: [
        { href: '/docs/api/convert.md', label: 'convert(): resize, shrink or change the format' },
        { href: '/docs/api/open-image.md', label: 'openImage(): find, count and measure objects' },
        { href: '/docs/api/run-many.md', label: 'runMany(): one table for many files' },
        {
          href: '/docs/find-and-compare.md',
          label: `Find, compare and read pictures, also in PDFs${upcoming}`,
        },
        {
          href: '/docs/api/compare.md',
          label: `openImage().compare(): what changed between two pictures${upcoming}`,
        },
        { href: '/pdf.md', label: `openPdfPages(): draw a PDF page and read its words${upcoming}` },
        { href: '/recipes/thumbnail.md', label: 'Node.js JPEG inside 320 × 320, no enlargement' },
        { href: '/recipes/upload.md', label: 'Browser JPEG to FormData, 100 KB file limit' },
        { href: '/recipes/lambda.md', label: 'Lambda base64 thumbnail, test locally' },
        { href: '/recipes/jimp.md', label: 'Jimp avatar crop to JPEG' },
        { href: '/recipes/sharp.md', label: 'Sharp preview to Buffer and dimensions' },
        { href: '/recipes/html-jpeg.md', label: 'One HTML file, no build step: JPEG under 100 KB' },
      ],
    },
    {
      id: 'inspect',
      title: 'Identify an unknown file',
      text: 'Import `inspect` from `purejsimage/inspect`. It takes a File in a browser and also a path in Node.js. Check `status` and `datasets[].operations` before choosing `preview`, `readPoint` or `extract`. Use `scan` for related files and `openInspection` for repeated reads.',
      links: [
        { href: '/tools/image-inspector/', label: 'Open a local file and copy JavaScript' },
        {
          href: '/docs/image-inspector.md',
          label: 'Use the inspection API and CLI',
        },
      ],
    },
    {
      id: 'samples',
      title: 'Read measurements, medical images or maps',
      text: 'An image codec gives colors for display. A scientific or geographic reader gives the original numbers with their units and positions. Each format has a reader of its own.',
      links: [
        { href: '/docs/science.md', label: 'Read numbers from a scientific file, by format' },
        { href: '/docs/medical-images.md', label: 'DICOM and NIfTI: Hounsfield units and windows' },
        { href: '/docs/maps.md', label: 'GeoTIFF: read a window and calculate NDVI' },
        { href: '/recipes/gsf.md', label: 'Measure 7.81 nm from GSF heights in metres' },
        { href: '/recipes/html-gsf.md', label: 'The same GSF heights in one HTML file' },
        {
          href: '/recipes/html-fits.md',
          label: 'FITS cube plane min, max and mean in one HTML file',
        },
      ],
    },
    {
      id: 'find',
      title: 'Find a page',
      text: 'Check `read.status`, `write.status` and `boundary` separately. JPEG 2000 (JP2) is read-only. Keep Sharp for required libvips operations or Jimp for its plugins.',
      links: [
        { href: '/capabilities.json', label: 'Current format support' },
        { href: '/troubleshooting/index.json', label: 'Troubleshooting by symptom' },
        { href: '/docs/index.json', label: 'Topics and methods with Markdown links' },
        { href: '/scientific/measurements/index.md', label: 'Measurements and CLI' },
        { href: '/llms-full.txt', label: 'Full implementation guide' },
      ],
    },
    {
      id: 'projects',
      title: 'Choose a PureJsImage repository',
      text: 'The corpus includes files the library cannot read.',
      links: [
        { href: 'https://github.com/PureJsImage', label: 'Organization' },
        { href: 'https://github.com/PureJsImage/PureJsImage', label: 'Library' },
        { href: 'https://github.com/PureJsImage/PureJsImage-LabViewer', label: 'Browser apps' },
        { href: 'https://github.com/PureJsImage/PureJsImage-corpus', label: 'Test corpus' },
        { href: 'https://github.com/PureJsImage/skills', label: 'Skills for coding agents' },
      ],
    },
  ],
  related: ['open', 'resize', 'encode-to-size'],
}

export const chapterGroups = [
  { label: 'Getting started', items: [introduction, ...basics] },
  { label: 'Working with images', items: workflows },
  { label: 'Production', items: production },
  { label: 'Integrations and migration', items: integrations },
  { label: 'Scientific imaging', items: [science, medical, maps] },
]
export const chapters: readonly Chapter[] = [
  ...chapterGroups.flatMap((group) => group.items),
  agents,
  api,
]
export const chapterUrl = (id: string) => (id === 'index' ? '/docs/' : `/docs/${id}/`)

export function pageFor(data: Chapter | Method) {
  const method = 'signature' in data
  const path = method ? methodUrl(data.id) : chapterUrl(data.id)
  return {
    data,
    path,
    slug: path.slice('/docs/'.length, -1) || 'index',
    markdown: method ? `/docs/api/${data.id}.md` : `/docs/${data.id}.md`,
    title: method ? `${data.name}()` : data.title,
  }
}
export const pages = [...chapters, ...methods].map(pageFor)
export type DocPage = ReturnType<typeof pageFor>

export function exampleSetup(method: Method) {
  if (method.unreleased)
    return `Use a source checkout containing this method. Run \`npm ci\` and \`npm run build\`, then ${
      method.runtime === 'Browser'
        ? 'bundle this module for a browser from the repository root'
        : 'save this module in the repository root as `example.mjs` and run `node example.mjs`'
    }.`
  const install = `npm install purejsimage@${docsVersion}`
  return method.runtime === 'Browser'
    ? `Run \`${install}\` in a browser project with an ES module bundler.`
    : `Use Node.js 22 or newer. In an empty folder, run \`${install}\`, save this as \`example.mjs\` and run \`node example.mjs\`.`
}

export function sampleFor(method: Method) {
  if (!method.example.includes('photo.jpg')) return
  return method.runtime === 'Browser'
    ? 'Serve the sample at /photo.jpg.'
    : 'Save the sample as photo.jpg beside the script.'
}

export function linksFor(data: Method | Chapter) {
  const links = data.related.map((id) => {
    const method = methodById(id)
    return {
      href: methodUrl(id),
      label: `${method.name}()${method.unreleased ? ' (unreleased)' : ''}`,
    }
  })
  if ('signature' in data) {
    const program = methodPrograms[data.id]
    if (program)
      links.push({ href: playgroundLink(program), label: 'Open this example in the playground' })
    if (data.guide) links.push(data.guide)
    links.push({ href: `/api/#${data.id}`, label: 'Full API reference' })
  }
  return links
}

export const isWorkflow = (chapter: Chapter) => workflows.some((item) => item.id === chapter.id)
export const workflowSetup = ({ unreleased }: Chapter) =>
  `Use Node.js 22 or newer with ${unreleased ? 'a build from source' : `\`npm install purejsimage@${docsVersion}\``}. Save this as \`example.mjs\` and run \`node example.mjs\`.`
