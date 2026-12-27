import { delimiter } from 'node:path'
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import { Look, type LookOptions, type ScanOptions } from '../shared/look.ts'
import { fileBelow, nodeLibrary } from '../shared/look-folder.ts'
import { lookTool } from '../shared/look-request.ts'

const folderFlag = 'purejsimage-folder'
/** A zoom often follows within a minute. Reopening a photo of 24 megapixels takes 3 seconds. */
const keepOpen = 60_000

/** What the chosen model takes. Pi knows this for the models that it lists. */
function modelOptions({ model }: Pick<ExtensionContext, 'model'>): LookOptions {
  const { maxWidth = 1568, maxHeight = 1568 } = model?.inputLimits?.images?.resize ?? {}
  return {
    keepOpen,
    maxEdge: Math.max(28, Math.min(1568, maxWidth, maxHeight)),
    pictures: model?.input.includes('image') ?? true,
  }
}

/** Register `purejsimage_look`, a tool that shows pictures from image files and PDFs to the model. */
export default function purejsimage(pi: ExtensionAPI, options: ScanOptions = {}) {
  pi.registerFlag(folderFlag, {
    type: 'string',
    description: `More folders that ${lookTool.name} may open, separated by "${delimiter}"`,
  })
  let folder = process.cwd()
  const look = new Look<string>({
    file(path) {
      const more = pi.getFlag(folderFlag)
      const others = typeof more === 'string' ? more.split(delimiter).filter(Boolean) : []
      return fileBelow(path, [folder, ...others])
    },
    library: nodeLibrary,
  })
  pi.registerTool({
    ...lookTool,
    label: 'Look at image',
    description: `${lookTool.description} For a small JPEG, PNG, GIF, WebP or BMP, read is enough.`,
    promptSnippet:
      'Show TIFF, PSD, DICOM, microscopy, GeoTIFF and FITS images, PDF pages and figures, and small details in large photos',
    promptGuidelines: [
      `Use ${lookTool.name} to see a PDF page or an image that read cannot open, and to zoom into a large image. Do not convert the file first.`,
    ],
    annotations: { readOnlyHint: true },
    async execute(_id, params, signal, _update, context) {
      folder = context.cwd
      const { text, picture, failed } = await look.look(
        params,
        { ...options, ...modelOptions(context) },
        signal,
      )
      return {
        content: [
          { type: 'text', text },
          ...(picture
            ? [
                {
                  type: 'image' as const,
                  data: Buffer.from(picture.bytes).toString('base64'),
                  mimeType: picture.mimeType,
                },
              ]
            : []),
        ],
        details: picture && {
          width: picture.width,
          height: picture.height,
          tokens: picture.tokens,
        },
        ...(failed ? { isError: true } : {}),
      }
    },
  })
  pi.on('session_shutdown', () => look.close())
}
