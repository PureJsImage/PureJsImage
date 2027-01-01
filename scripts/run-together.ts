// Run shell commands at the same time and print the output of each one when it ends.
import { spawn } from 'node:child_process'
import { availableParallelism } from 'node:os'

// Most of these commands use more than one core. With one command per core, npm was too slow in CI.
export async function runTogether(
  commands: readonly string[],
  limit = Math.max(2, Math.floor(availableParallelism() / 2)),
  print: (text: string) => void = (text) => process.stdout.write(text),
) {
  const waiting = [...commands]
  const failed: string[] = []
  async function worker() {
    for (let command = waiting.shift(); command; command = waiting.shift()) {
      const start = performance.now()
      const child = spawn(command, { shell: true, stdio: ['ignore', 'pipe', 'pipe'] })
      const output: Buffer[] = []
      for (const stream of [child.stdout, child.stderr])
        stream.on('data', (data: Buffer) => output.push(data))
      const code = await new Promise<number | null>((resolve, reject) => {
        child.once('close', resolve).once('error', reject)
      })
      if (code !== 0) failed.push(command)
      const seconds = Math.round((performance.now() - start) / 1000)
      print(
        `${Buffer.concat(output)}\n${code === 0 ? 'Passed' : 'Failed'}: ${command} (${seconds} s)\n`,
      )
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, commands.length) }, worker))
  return failed
}

if (import.meta.main) {
  const failed = await runTogether(process.argv.slice(2))
  if (failed.length > 0) {
    console.error(`Failed: ${failed.join(', ')}`)
    process.exitCode = 1
  }
}
