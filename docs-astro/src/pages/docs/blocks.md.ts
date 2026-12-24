/// <reference types="vite/client" />
import guide from '../../../../docs/blocks.md?raw'
import { docsVersion } from '../../data/docs/catalog.ts'
import { markdownResponse } from '../../data/docs/markdown.ts'

// The guide in the package. Its links to other guides point to the published package.
export const GET = () =>
  markdownResponse(
    guide.replace(/\]\(([a-z-]+\.md)/gu, `](https://unpkg.com/purejsimage@${docsVersion}/docs/$1`),
  )
