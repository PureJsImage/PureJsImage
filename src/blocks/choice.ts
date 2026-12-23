import { throwIfAborted } from '../abort.ts'
import type { Choice, ChoiceError } from '../convert/choice-error.ts'
import { ImageError } from '../errors.ts'
import type { Session } from '../inspect/inspect.ts'
import type { Program } from '../programs/types.ts'
import type { SourceOptions } from './source.ts'

/** The file holds several images. `suggested` is a complete program that would run. */
export class OpenChoiceError extends ImageError {
  declare readonly code: ChoiceError['code']
  readonly choices: readonly Choice[]
  readonly suggested: Program

  constructor(
    code: ChoiceError['code'],
    message: string,
    choices: readonly Choice[],
    suggested: Program,
  ) {
    super(code, message)
    this.name = 'OpenChoiceError'
    this.choices = choices
    this.suggested = suggested
  }

  /** The same choice in a program with steps. */
  within(program: Program) {
    const { code, message, choices, suggested } = this
    const { open = {} } = suggested
    return new OpenChoiceError(code, message, choices, { ...program, open })
  }

  toJSON() {
    const { code, message, choices, suggested } = this
    return { code, message, choices, suggested }
  }
}

/**
 * The answers that the file leaves open, with one that works. The number of the dataset when only one
 * holds an image, next to lines of coordinates. Nothing when a choice is not the cause.
 */
export async function openChoice(
  session: Session,
  { signal, companions: _files, name: _name, limits: _limits, ...select }: SourceOptions,
): Promise<OpenChoiceError | number | undefined> {
  // A name can identify a dataset on its own. Keep the error from that lookup.
  if (typeof select.channel === 'string') return
  const { chooseImage } = await import('../convert/choice.ts')
  const { ChoiceError } = await import('../convert/choice-error.ts')
  const { at = {}, dataset, axes, channel, frame } = select
  const all = Object.keys(at).filter((axis) => at[axis] === 'all')
  const recipe = {
    // Steps can need values, so the suggestion never reads an axis as colors.
    format: 'npy' as const,
    at: Object.fromEntries(
      Object.entries(at).map(([axis, index]) => [axis, index === 'all' ? 0 : index]),
    ),
    ...(dataset === undefined ? {} : { dataset }),
    ...(axes ? { axes } : {}),
    ...(channel === undefined ? {} : { channel }),
    ...(frame === undefined ? {} : { frame }),
  }
  try {
    const { recipe: found } = await chooseImage(session, recipe, signal ? { signal } : {})
    return dataset === undefined ? found.dataset : undefined
  } catch (error) {
    throwIfAborted(signal)
    if (!(error instanceof ChoiceError) || error.code === 'CHOOSE_COMPONENT') return
    const { code, message, choices, suggested } = error
    if (!suggested) return
    const { at = {}, dataset, axes, channel, frame } = suggested
    const open = {
      ...select,
      ...(dataset === undefined ? {} : { dataset }),
      ...(axes ? { axes } : {}),
      ...(channel === undefined ? {} : { channel }),
      ...(frame === undefined ? {} : { frame }),
      ...(Object.keys(at).length
        ? { at: { ...at, ...Object.fromEntries(all.map((axis) => [axis, 'all' as const])) } }
        : {}),
    }
    return new OpenChoiceError(code, message, choices, { version: 1, open, steps: [] })
  }
}
