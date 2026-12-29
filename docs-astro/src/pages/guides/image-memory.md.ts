/// <reference types="vite/client" />
import guide from '../../../../docs/image-memory.md?raw'
import { markdownResponse } from '../../data/docs/markdown.ts'

export const GET = () => markdownResponse(guide)
