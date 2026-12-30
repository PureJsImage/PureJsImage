/// <reference types="vite/client" />
import { blogPosts } from '../data/blog.ts'
import { pages } from '../data/docs/catalog.ts'
import documentation from '../data/documentation-data.json' with { type: 'json' }
import { integrations } from '../data/integrations.ts'
import { measurementGuides } from '../data/measurement-guides.ts'
import { recipePath } from '../data/recipes.ts'
import { imageTasks } from '../data/tasks.ts'
import { tools } from '../data/tools.ts'
import { problemIndex } from '../data/troubleshooting/index.ts'
import apiSource from './api.astro?raw'

export const prerender = true

// Use the same method names and fragment IDs that the API page renders.
export function GET(): Response {
  const entries: { title: string; href: string; keywords: string; markdown?: string }[] = [
    {
      title: 'Inspect, preview, extract and scan files',
      href: '/docs/image-inspector/',
      markdown: '/docs/image-inspector.md',
      keywords:
        'CLI JavaScript native sample inventory resume missing companion preview error.inspection.code',
    },
    {
      title: 'Which picture does convert use?',
      href: '/guides/main-picture/',
      markdown: '/guides/main-picture.md',
      keywords:
        'frame poster pages dataset composite thumbnail grid HEIC EXIF orientation PSD APNG TIFF ICO PDF',
    },
    {
      title: 'Accept image uploads',
      href: '/guides/uploads/',
      markdown: '/guides/uploads.md',
      keywords:
        'convertMany WebP thumbnails metadata privacy color describe verify losses changes errors HEIC SVG ImageData canvas RGBA details.input suggested damaged JPEG',
    },
    {
      title: 'Plan memory for image uploads',
      href: '/guides/image-memory/',
      markdown: '/guides/image-memory.md',
      keywords:
        'maxManagedBytes MemoryBudget queue sink stream inputBytes details.alternatives crop',
    },
    {
      title: 'Split a browser bundle',
      href: '/guides/#browser',
      keywords: 'esbuild Vite webpack Next.js dynamic imports chunks',
    },
    {
      title: 'Optional WebAssembly acceleration',
      href: '/api/#wasm-acceleration',
      keywords: 'WASM SIMD cost JPEG writer WebP AVIF resize',
    },
    {
      title: 'Brand assets',
      href: '/brand/',
      keywords: 'PureJsImage logo logos icon wordmark PNG SVG download',
    },
    {
      title: 'Make your first thumbnail',
      href: '/guides/#install',
      keywords: 'getting started install npm Node.js',
    },
    {
      title: 'Full API on one page',
      href: '/api/',
      keywords: 'createImageLibrary methods options',
    },
    {
      title: 'Set up a coding agent',
      href: '/docs/agents/#skill',
      markdown: '/docs/agents.md',
      keywords:
        'Codex Claude Code CLAUDE.md AGENTS.md AI agent skills skill Cursor prompt line install',
    },
    {
      title: 'Set input byte and pixel limits',
      href: '/api/#limits',
      keywords:
        'maxInputBytes maxPixels maxDecodedBytes maxWidth maxHeight maxFrames maxAnimationPixels maxWebpHuffmanBytes ImageLimits untrusted files',
    },
    {
      title: 'Handle an image error',
      href: '/api/#errors',
      keywords:
        'ImageError LIMIT_EXCEEDED UNSUPPORTED_OPERATION UNSUPPORTED_FORMAT INVALID_INPUT TRUNCATED_INPUT unsupported format invalid input',
    },
    {
      title: 'Compare resize modes',
      href: '/resize-image-nodejs/#crop',
      keywords: 'fit fill cover contain inside outside padding',
    },
    {
      title: 'Runtime memory',
      href: '/benchmarks/memory/',
      keywords: 'benchmark guest host RSS isolate',
    },
    {
      title: 'Peak memory, speed and image quality',
      href: '/performance/',
      keywords: 'compare benchmark memory RSS speed quality Jimp Sharp WASM',
    },
    {
      title: 'Benchmark with coding agents',
      href: '/agent-benchmarks/',
      markdown: '/agent-benchmarks/index.md',
      keywords: 'AI agent Claude success rate cost tokens time tasks',
    },
    {
      title: 'Use a browser worker',
      href: '/api/#entry-worker',
      keywords: 'createImageWorker serveImageWorker queue',
    },
    { title: 'JPEG XL tools', href: '/jpeg-xl/', keywords: 'jxl recompression lossless' },
    {
      title: 'Explore Hubble images in your browser',
      href: '/astronomy/',
      keywords: 'FITS ASDF XISF viewer stretch nebula galaxy astronomy bands',
    },
    {
      title: 'Plot a TESS light curve',
      href: '/astronomy/tess/',
      keywords: 'pi mensae transit photometry binary FITS table TIME SAP_FLUX',
    },
    {
      title: 'Astronomy images, cubes and spectra',
      href: '/scientific/astronomy/',
      keywords: 'JavaScript ASDF XISF astronomy Zarr sky radio frequency axes XRADIO',
    },
    {
      title: 'Read and write FITS files',
      href: '/scientific/fits/',
      keywords: 'fz gzip rice WCS TAN sky coordinates table HDU encodeFits writeFits',
    },

    {
      title: 'Contribute to PureJsImage',
      href: '/contributing/',
      keywords: 'contributors issues pull request test',
    },
    // These have an entry with Markdown below.
    ...imageTasks(documentation.support.stableCodecNames).filter(
      ({ href }) => !['/cite/', '/copies/', '/compare/', '/pdf/', '/view/'].includes(href),
    ),
    {
      title: 'Image processing integrations',
      href: '/integrations/',
      keywords: 'npm packages plugins middleware',
    },
    ...integrations.map(({ slug, title, description, keywords }) => ({
      title,
      href: `/integrations/${slug}/`,
      keywords: `@purejsimage/${slug} ${keywords} ${description}`,
      markdown: `/integrations/${slug}.md`,
    })),
    ...measurementGuides.map(({ title, href, keywords, markdown, version }) => ({
      title: `${title} (${version})`,
      href,
      keywords,
      markdown,
    })),
    {
      title: 'Read scientific files',
      href: '/scientific-formats/',
      keywords: documentation.support.scientificReaderFamilies
        .flatMap((family) => family.readerIds)
        .join(' '),
    },
  ]
  for (const { data, path, title } of pages) {
    if ('sections' in data)
      entries.push({
        title,
        href: path,
        keywords: `docs ${data.sections.map((section) => section.title).join(' ')}`,
      })
  }
  for (const [, id, title] of apiSource.matchAll(
    /<ApiMethod\s+id="([^"]+)">([^<]+)<\/ApiMethod>/gu,
  )) {
    if (!id || !title) continue
    const page = pages.find(({ data }) => 'signature' in data && data.id === id)
    const parameters =
      page && 'parameters' in page.data
        ? page.data.parameters.map((param) => param.name).join(' ')
        : ''
    entries.push({ title, href: page?.path ?? `/api/#${id}`, keywords: `api ${id} ${parameters}` })
  }
  for (const post of blogPosts) {
    const existing = entries.find(({ href }) => href === post.href)
    if (existing) existing.keywords += ` ${post.title}`
    else entries.push({ title: post.title, href: post.href, keywords: post.topic })
  }
  entries.push(
    { title: 'Free image tools', href: '/tools/', keywords: 'inspect compare test calculator' },
    {
      title: 'What a model sees',
      href: '/view/',
      markdown: '/view.md',
      keywords: 'openView Claude GPT AI zoom tokens overview preview',
    },
    {
      title: 'What changed',
      href: '/compare/',
      markdown: '/compare.md',
      keywords: 'compare images difference align pixels ignore layers frames pages CSV',
    },
    {
      title: 'Find copies',
      href: '/copies/',
      markdown: '/copies.md',
      keywords:
        'findCopies duplicate images photos folder search crop PDF figures PSD layers TIFF pages',
    },
    {
      title: 'PDF to image and text',
      href: '/pdf/',
      markdown: '/pdf.md',
      keywords:
        'openPdfPages convert pdf page to png jpg render draw thumbnail extract read text words coordinates boxes search find pdf.js pdfjs mupdf pdfium poppler font scan ocr form',
    },
    {
      title: 'Check a citation',
      href: '/cite/',
      markdown: '/cite.md',
      keywords:
        'cite openCitation verify check answer number source evidence quote proof pdf table value row heading region page link hallucination tokens crop',
    },
    ...tools.map(({ slug, title, keywords }) => ({ title, href: `/tools/${slug}/`, keywords })),
    {
      title: 'Analyze a scanned TIFF page with image-js',
      href: '/guides/image-js/',
      keywords: 'image-js imagejs grayscale pixels PackBits CCITT Group 4 ink regions',
    },
    {
      title: 'Image playground',
      href: '/playground/',
      keywords:
        'try resize crop focal point quality change image code browser interactive example threshold count objects measure steps program',
    },
    {
      title: 'Find, count and measure objects',
      href: '/docs/blocks/',
      keywords:
        'openImage blocks steps threshold otsu objects outline blur median background split nuclei particles table report',
    },
    {
      title: 'Image upload test',
      href: '/image-upload-test/',
      markdown: '/image-upload-test.md',
      keywords:
        'JavaScript browser photo orientation GPS HDR gain map MIME HEIC color memory thumbnails upload handler',
    },
    {
      title: 'Convert an image',
      href: '/convert/',
      keywords:
        'converter webp avif jpeg png gif tiff size limit KB base64 AI model screenshot compress download',
    },
    {
      title: 'Troubleshooting',
      href: '/troubleshooting/',
      keywords: 'fix error message symptom debugging problems',
      markdown: '/troubleshooting/index.md',
    },
    ...problemIndex.map(({ title, href, keywords, markdown }) => ({
      title,
      href,
      keywords,
      markdown,
    })),
  )
  return Response.json(
    entries.map((entry) => ({
      ...entry,
      markdown:
        entry.markdown ??
        pages.find((page) => page.path === entry.href)?.markdown ??
        recipePath(entry.href),
    })),
  )
}
