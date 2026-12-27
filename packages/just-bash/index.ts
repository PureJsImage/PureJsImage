import type { Command, ExecResult, ResolvedCommandContext } from 'just-bash'
import type { CommandFiles, CommandLimits, CommandOptions } from 'purejsimage/command'

// The published core still lacks the reader for scans.
export interface PurejsimageOptions
  extends Pick<CommandOptions, Extract<keyof CommandOptions, 'fonts' | 'words'>> {
  /** What one command may read, decode and write. The limits of the shell hold too. */
  readonly limits?: CommandLimits
}

const name = 'purejsimage'
const mib = 2 ** 20
// These end the whole script. The browser entry of just-bash does not export the classes.
const fatal = ['ExecutionLimitError', 'ExecutionAbortedError', 'SecurityViolationError']

/** just-bash keeps piped bytes in a string, one character for each byte. */
function bytesOf(piped: ResolvedCommandContext['stdin']) {
  const text = String(piped)
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < bytes.length; i++) bytes[i] = text.charCodeAt(i)
  return bytes
}

function textOf(bytes: Uint8Array) {
  let text = ''
  for (let at = 0; at < bytes.length; at += 32_768)
    text += String.fromCharCode(...bytes.subarray(at, at + 32_768))
  return text
}

async function execute(
  args: string[],
  { fs, cwd, stdin, limits: shell, signal, executionScope: scope }: ResolvedCommandContext,
  options: PurejsimageOptions,
): Promise<ExecResult> {
  const { limits, fonts } = options
  const { runCommand } = await import('purejsimage/command')
  let failure: unknown
  /** Use the shell while the command may, and keep an error that must end the script. */
  const asked = async <T>(path: string, work: (path: string) => Promise<T>) => {
    signal?.throwIfAborted()
    try {
      return await work(fs.resolvePath(cwd, path))
    } catch (error) {
      if (error instanceof Error && fatal.includes(error.name)) failure ??= error
      throw error
    }
  }
  const leases: { release(): void }[] = []
  const files: CommandFiles = {
    stat: (path) =>
      asked(path, async (full) => {
        if (!(await fs.exists(full))) return
        const { size, isDirectory } = await fs.stat(full)
        return { bytes: size, folder: isDirectory }
      }),
    list: (path) => asked(path, (full) => fs.readdir(full)),
    read: (path) =>
      asked(path, async (full) => {
        const bytes = await fs.readFileBuffer(full).catch((error: unknown) => {
          // OverlayFs and ReadWriteFs have a limit of their own, and their error does not name it.
          if (error instanceof Error && error.message.startsWith('EFBIG'))
            throw new Error('EFBIG: it is larger than maxFileReadSize of this file system allows')
          throw error
        })
        scope?.consumeInput(bytes.length, name)
        const lease = scope?.reserveBytes(bytes.length, name)
        if (lease) leases.push(lease)
        return bytes
      }),
    write: (path, data, options?: { readonly exclusive: boolean }) =>
      asked(path, async (full) => {
        // Core 0.31.0 passes only the path and bytes.
        if (fs.createExclusive && (options?.exclusive ?? !args.includes('--overwrite'))) {
          // InMemoryFs.writeFile creates missing folders, but createExclusive needs its parent.
          const parent = full.slice(0, full.lastIndexOf('/'))
          if (parent && !(await fs.exists(parent))) await fs.mkdir(parent, { recursive: true })
          await fs.createExclusive(full, { mode: 0o600 })
        }
        await fs.writeFile(full, data)
      }),
  }
  try {
    const { stdout, stderr, exitCode } = await runCommand(args, files, {
      ...(signal && { signal }),
      ...(fonts && { fonts }),
      ...('words' in options && { words: options.words }),
      ...(args.includes('-') && { stdin: bytesOf(stdin) }),
      limits: {
        ...limits,
        maxInputBytes: Math.min(limits?.maxInputBytes ?? 256 * mib, shell.maxInputBytes),
        maxOutputBytes: Math.min(
          limits?.maxOutputBytes ?? 64 * mib,
          shell.maxOutputSize,
          shell.maxStringLength,
        ),
      },
    })
    if (failure) throw failure
    return typeof stdout === 'string'
      ? { stdout, stderr, exitCode }
      : { stdout: textOf(stdout), stderr, exitCode, stdoutKind: 'bytes', stdoutEncoding: 'binary' }
  } finally {
    // After a cancelled command the shell has taken everything back itself.
    if (!signal?.aborted) for (const lease of leases) lease.release()
  }
}

/**
 * The command `purejsimage` for just-bash: `new Bash({ customCommands: [purejsimage()] })`. It
 * reads and writes only the files of that shell.
 */
export const purejsimage = (options: PurejsimageOptions = {}): Command => ({
  name,
  // Code of the host. It loads the part for a format when a file needs it, and an untrusted command may not.
  trusted: true,
  execute: (args, context) => execute(args, context, options),
})
