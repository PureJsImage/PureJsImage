/// <reference types="vite/client" />
import guide from '../../../../docs/scans.md?raw'
import { markdownResponse, withFullLinks } from '../../data/docs/markdown.ts'

export const GET = () => markdownResponse(withFullLinks(guide))
