/// <reference types="vite/client" />
import guide from '../../../../docs/evidence.md?raw'
import { markdownResponse, withFullLinks } from '../../data/docs/markdown.ts'

export const GET = () => markdownResponse(withFullLinks(guide))
