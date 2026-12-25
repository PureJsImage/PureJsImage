import { purejsimage } from '@purejsimage/just-bash'
import { tool } from 'ai'
import { Bash, OverlayFs } from 'just-bash'
import { z } from 'zod'

const fs = new OverlayFs({ root: './reports', maxFileReadSize: 256 * 2 ** 20 })
const bash = new Bash({ fs, cwd: fs.getMountPoint(), customCommands: [purejsimage()] })

export const tools = {
  bash: tool({
    description: 'Run a bash command. purejsimage --help lists commands for images and PDF pages.',
    inputSchema: z.object({ command: z.string() }),
    async execute({ command }, { abortSignal: signal }) {
      const { stdout, stderr, exitCode } = await bash.exec(command, signal ? { signal } : {})
      return { stdout, stderr, exitCode }
    },
  }),
  look: tool({
    description: 'Look at a picture, such as the one that purejsimage view wrote.',
    inputSchema: z.object({ path: z.string().regex(/\.(png|jpg)$/) }),
    execute: ({ path }) => bash.fs.readFile(bash.fs.resolvePath(bash.getCwd(), path), 'base64'),
    toModelOutput({ input: { path }, output: data }) {
      const mediaType = path.endsWith('.png') ? 'image/png' : 'image/jpeg'
      return { type: 'content', value: [{ type: 'file', mediaType, data: { type: 'data', data } }] }
    },
  }),
}
