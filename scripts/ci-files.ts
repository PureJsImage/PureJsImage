// CI supplies exact tracked names. Treat a damaged list as an error instead of
// letting an empty shard pass. Locally the runners keep their own discovery.
export function selectedFiles() {
  if (!process.env.PJI_FILES) return
  const files: unknown = JSON.parse(process.env.PJI_FILES)
  if (
    !Array.isArray(files) ||
    !files.length ||
    !files.every(
      (file: unknown) =>
        typeof file === 'string' && /^[\w./-]+$/u.test(file) && !file.includes('..'),
    )
  )
    throw new Error('Invalid CI files. Check the selected names in the plan.')
  return new Set<string>(files)
}
