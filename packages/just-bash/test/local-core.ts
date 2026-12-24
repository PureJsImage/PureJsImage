// `purejsimage/command` needs core 0.31.0. Until npm has it, run on the core of this repository.
// Then remove this file, `paths` in tsconfig.json and the override in the root package.json.
import { registerHooks } from 'node:module'

const root = new URL('../../../package.json', import.meta.url).href
registerHooks({
  resolve: (specifier, context, next) =>
    next(
      specifier,
      specifier === 'purejsimage' || specifier.startsWith('purejsimage/')
        ? { ...context, parentURL: root }
        : context,
    ),
})
