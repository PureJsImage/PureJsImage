import { commandArguments, nearest } from '../../cli/arguments.ts'
import { invalidInput } from '../../errors.ts'
import { describeBlocks } from '../describe.ts'
import { blockMeantBy } from '../names.ts'

/** `purejsimage blocks [NAME]`: every block in a line, or one of them in full. */
export async function blocksCommand(args: string[]) {
  const { positionals } = commandArguments('blocks', args, {})
  const [name, ...more] = positionals
  if (more.length) throw invalidInput('Use purejsimage blocks NAME for one block at a time.')
  const blocks = describeBlocks()
  if (name === undefined)
    return {
      schemaVersion: 1,
      commands: blocks.map((block) => `${block.name}: ${firstSentence(block.purpose)}`),
      help: 'Use purejsimage blocks NAME for the parameters and an example. A program is {"version":1,"steps":[...]}.',
    }
  const names = blocks.map((block) => block.name)
  const found =
    blocks.find((block) => block.name === name) ??
    blocks.find((block) => block.otherNames.includes(name))
  if (found) {
    const note = found.name === name ? undefined : blockMeantBy(name)
    return { schemaVersion: 1, ...(note ? { note } : {}), ...found }
  }
  const known = nearest(name, names)
  const hint = known ? `Did you mean ${known}?` : (blockMeantBy(name) ?? '')
  throw invalidInput(`There is no block "${name}". ${hint} Blocks: ${names.join(', ')}.`)
}

const firstSentence = (text: string) => /^.*?[.](?=$| [A-Z{'"])/u.exec(text)?.[0] ?? text
