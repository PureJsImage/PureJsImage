/// <reference types="vite/client" />
import guide from '../../../../docs/image-memory.md?raw'
import { markdownResponse, withFullLinks } from '../../data/docs/markdown.ts'

export const GET = () => markdownResponse(withFullLinks(guide))
