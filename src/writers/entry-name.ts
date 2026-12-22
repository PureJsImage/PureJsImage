import { invalidInput } from '../errors.ts'

export function checkEntryName(name: string) {
  if (
    name.split('/').some((part) => !part || part === '.' || part === '..' || /[\\\0:]/u.test(part))
  )
    throw invalidInput(`${JSON.stringify(name)} is not a file name inside the output`)
}
