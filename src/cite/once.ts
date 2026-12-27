/**
 * Keep the answers of a step that has no side effects, for as long as the object that it looks at. All
 * cells of a page ask for the same rows, columns and headings.
 */
export function remembered<Owner extends object, Answer>() {
  const known = new WeakMap<Owner, Map<string | number, Answer>>()
  return (owner: Owner, key: string | number, make: () => Answer): Answer => {
    let answers = known.get(owner)
    if (!answers) {
      answers = new Map()
      known.set(owner, answers)
    }
    const old = answers.get(key)
    if (old !== undefined || answers.has(key)) return old as Answer
    const made = make()
    answers.set(key, made)
    return made
  }
}
