/// <reference types="vite/client" />
import { docsVersion } from './docs/version.ts'
import short from './llms.txt?raw'
import full from './llms-full.txt?raw'

const guide = (text: string) => text.replaceAll('{{version}}', docsVersion)

export const llms = guide(short)
export const llmsFull = guide(full)
