import type { LanguageModel } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'

const usage = {
  inputTokens: { total: 0, noCache: 0, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 0, text: 0, reasoning: undefined },
}

/**
 * A stand-in for a model, so that the example runs without an account. It understands nothing: it
 * looks for the words in quotes, and repeats the line that the tool finds.
 */
export const demoModel = (): LanguageModel =>
  new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const last = prompt.at(-1)
      const texts = (last?.role === 'user' || last?.role === 'tool' ? last.content : []).flatMap(
        (part) => {
          if (part.type === 'text') return [part.text]
          if (part.type !== 'tool-result') return []
          if (part.output.type === 'error-text') return [part.output.value]
          return part.output.type === 'content'
            ? part.output.value.flatMap((item) => (item.type === 'text' ? [item.text] : []))
            : []
        },
      )
      const text = texts.join('\n')
      if (last?.role === 'user') {
        const [, path = ''] = /^File: (.+)$/mu.exec(text) ?? []
        const [, find] = /["“](.+?)["”]/u.exec(text.slice(text.indexOf('\n'))) ?? []
        return {
          content: [
            {
              type: 'tool-call',
              toolCallId: 'look',
              toolName: 'purejsimage_look',
              input: JSON.stringify({ path, ...(find ? { find } : {}) }),
            },
          ],
          finishReason: { unified: 'tool-calls', raw: undefined },
          usage,
          warnings: [],
        }
      }
      const [, page, line] = /^Page (\d+), zoom [^:]+: (".+")$/mu.exec(text) ?? []
      return {
        content: [{ type: 'text', text: line ? `Page ${page} says ${line}.` : text }],
        finishReason: { unified: 'stop', raw: undefined },
        usage,
        warnings: [],
      }
    },
  })
