// An E2B template with the purejsimage command. The default E2B images have Node.js 20, which is
// too old, so this starts from the Node.js 22 image.
// Put install.sh from the folder above next to this file, set E2B_API_KEY, then run:
//   npm install e2b@2.68.0
//   node template.ts
// Start a sandbox with Sandbox.create('purejsimage').
import { defaultBuildLogger, Template } from 'e2b'

export const template = Template()
  .fromNodeImage('22.24.0-bookworm-slim')
  .copy('install.sh', '/usr/local/share/purejsimage/install.sh')
  .runCmd('sh /usr/local/share/purejsimage/install.sh', { user: 'root' })

if (import.meta.main)
  await Template.build(template, 'purejsimage', {
    cpuCount: 2,
    memoryMB: 1024,
    onBuildLogs: defaultBuildLogger(),
  })
