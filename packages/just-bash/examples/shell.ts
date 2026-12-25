// Run one command on a folder. New files stay in memory, so the folder does not change.
// node examples/shell.ts FOLDER 'purejsimage view plan.tif && ls'
import { purejsimage } from '@purejsimage/just-bash'
import { Bash, OverlayFs } from 'just-bash'

const [root = '.', command = 'purejsimage --help'] = process.argv.slice(2)
const fs = new OverlayFs({ root, maxFileReadSize: 256 * 2 ** 20 })
const bash = new Bash({ fs, cwd: fs.getMountPoint(), customCommands: [purejsimage()] })
const { stdout, stderr, exitCode } = await bash.exec(command)
process.stdout.write(stdout)
process.stderr.write(stderr)
process.exitCode = exitCode
