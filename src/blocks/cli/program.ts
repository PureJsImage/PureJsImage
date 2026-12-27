import { open } from 'node:fs/promises'
import { ImageError, invalidInput, limitExceeded } from '../../errors.ts'
import { cliMessage, commandInput, selectionOptions } from '../../inspect/cli.ts'
import { namedPath } from '../../inspect/node-input.ts'
import type { ImageInput } from '../../node-source.ts'
import type { Program } from '../../programs/types.ts'
import { OpenChoiceError } from '../choice.ts'
import type { RunOptions } from '../entry.ts'

const string = { type: 'string' } as const
const list = { type: 'string', multiple: true } as const
/** Flags that say what to open, and which file a second image is. */
export const openingFlags = {
  input: list,
  reader: string,
  limits: string,
  page: string,
  dataset: string,
  axes: string,
  at: list,
  channel: string,
  frame: string,
  level: string,
  'tolerant-decoding': string,
} as const
/** Flags that can come more than once. */
export const lists = ['at', 'input', 'out']

type Values = {
  [K in keyof typeof openingFlags]?: K extends 'input' | 'at' ? string[] : string
} & { region?: string }

const maximumBytes = 1024 * 1024

const isProgram = (value: unknown): value is Program =>
  typeof value === 'object' && value !== null && 'steps' in value

/** The JSON of a program. `run` checks what is in it. */
async function readProgram(path: string): Promise<Program> {
  const file = await open(await namedPath(path))
  try {
    const { size } = await file.stat()
    if (size > maximumBytes)
      throw limitExceeded(`"${path}" is too large for a program. Put the program before the image.`)
    const text = await file.readFile('utf8')
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch (error) {
      // The error quotes the text, so an image in the place of the program would print its bytes.
      const reason =
        text.trimStart().startsWith('{') && error instanceof Error
          ? error.message.slice(0, 200)
          : 'Put the program before the image.'
      throw invalidInput(`"${path}" is not a program. It has to be JSON. ${reason}`)
    }
    if (isProgram(value)) return value
    throw invalidInput(
      `"${path}" is not a program. It has no "steps". Start from {"version":1,"steps":[{"gray":{}}]}.`,
    )
  } finally {
    await file.close()
  }
}

/** `NAME=FILE` */
export function named(text: string, flag: string, example: string) {
  const [, name, path] = /^([^=]+)=(.+)$/su.exec(text) ?? []
  if (name && path) return [name, path] as const
  throw invalidInput(`Use ${flag} NAME=FILE, such as ${flag} ${example}.`)
}

/** The program in a file with the flags of the command in its `open`, and the options of the run. */
export async function programOf(
  path: string,
  { input = [], ...values }: Values,
  signal: AbortSignal,
) {
  const program = await readProgram(path)
  const flags = await selectionOptions(values, signal)
  const { limits, signal: _signal, ...open } = flags
  const at = { ...program.open?.at, ...open.at }
  const inputs = input.map((text) => {
    const [name, file] = named(text, '--input', 'before=old.png')
    return [name, commandInput(file)] as const
  })
  const options: RunOptions<ImageInput | URL> = {
    signal,
    ...(limits ? { limits } : {}),
    ...(inputs.length ? { inputs: Object.fromEntries(inputs) } : {}),
  }
  // A page and a dataset exclude each other, so one flag takes the place of both.
  const { page: _page, dataset: _dataset, ...rest } = program.open ?? {}
  const kept = open.page === undefined && open.dataset === undefined ? program.open : rest
  const chosen = { ...kept, ...open, ...(Object.keys(at).length ? { at } : {}) }
  return { program: { ...program, open: chosen }, options }
}

/** A needed choice is a result, with a program that would run. Other errors name flags. */
export function answerOr(error: unknown) {
  if (error instanceof OpenChoiceError) {
    const { code, message, choices, suggested } = error
    return {
      schemaVersion: 1,
      status: 'choice-needed' as const,
      code,
      message: cliMessage(message),
      choices,
      suggested,
    }
  }
  if (error instanceof ImageError && error.constructor === ImageError)
    throw new ImageError(error.code, cliMessage(error.message))
  throw error
}
