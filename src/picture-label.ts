/** The name of one picture of a file, such as `paper.pdf#page=5`. */
export function label({ file, ...choice }: { readonly file: string }) {
  const fields = Object.entries(choice)
  return fields.length
    ? `${file}#${fields.map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('&')}`
    : file
}
