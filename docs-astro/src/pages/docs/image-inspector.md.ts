/// <reference types="vite/client" />
import guide from '../../../../docs/image-inspector.md?raw'
import { markdownResponse } from '../../data/docs/markdown.ts'

export const GET = () => markdownResponse(guide)
