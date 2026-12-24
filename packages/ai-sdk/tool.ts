import { jsonSchema, type Tool, tool } from 'ai'
import type { Look, LookOptions } from '../shared/look.ts'
import { lookTool } from '../shared/look-request.ts'

/** What the model sends. The tool checks it and answers with advice when it is wrong. */
export interface LookInput {
  path: string
  page?: number
  find?: string
  dataset?: number
  plane?: string
  zoom?: number[]
  range?: number[]
}

/** The answer. It is plain JSON, so a chat can be stored and sent again. */
export interface LookOutput {
  text: string
  picture?: {
    mediaType: 'image/png' | 'image/jpeg'
    /** The picture as Base64. */
    data: string
    width: number
    height: number
    /** An estimate, at one token for 28 x 28 pixels. */
    tokens: number
  }
  /** Nothing was shown. The text says why, and what to do next. */
  failed?: true
}

// The SDK takes a type here, but not an interface.
export type ImageTools = { purejsimage_look: Tool<LookInput, LookOutput> }

function base64(bytes: Uint8Array) {
  let text = ''
  for (let start = 0; start < bytes.length; start += 0x8000)
    text += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  return btoa(text)
}

const { required, ...parameters } = lookTool.parameters

export function toolsOf(look: Pick<Look<never>, 'look'>, options: LookOptions): ImageTools {
  return {
    purejsimage_look: tool({
      description: lookTool.description,
      inputSchema: jsonSchema<LookInput>({ ...parameters, required: [...required] }),
      async execute(input, { abortSignal }): Promise<LookOutput> {
        const { text, picture, failed } = await look.look(input, options, abortSignal)
        if (!picture) return failed ? { text, failed } : { text }
        const { bytes, mimeType: mediaType, width, height, tokens } = picture
        return { text, picture: { mediaType, data: base64(bytes), width, height, tokens } }
      },
      toModelOutput: ({ output: { text, picture, failed } }) =>
        failed
          ? { type: 'error-text', value: text }
          : {
              type: 'content',
              value: [
                { type: 'text', text },
                ...(picture
                  ? [
                      {
                        type: 'file' as const,
                        mediaType: picture.mediaType,
                        data: { type: 'data' as const, data: picture.data },
                      },
                    ]
                  : []),
              ],
            },
    }),
  }
}
