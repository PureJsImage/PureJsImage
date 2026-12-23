/// <reference types="vite/client" />
import guide from '../../../docs/copies-tool.md?raw'
import { markdownResponse } from '../data/docs/markdown.ts'

export const GET = () => markdownResponse(guide)
