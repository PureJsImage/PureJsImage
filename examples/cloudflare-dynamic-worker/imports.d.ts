declare module '*.txt' {
  const code: string
  export default code
}
declare module 'job' {
  export function run(file: Uint8Array): Promise<{ answer: unknown; pictures: Uint8Array[] }>
}
