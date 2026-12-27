/** A note that stands at least so often, and is longer than its number, stands once at the end. */
const leastTimes = 3
const leastLetters = 40

/** Long notes that come again get a number, and stand once below all lines. */
export class NotesOnce {
  readonly #counts = new Map<string, number>()
  readonly #numbers = new Map<string, number>()

  /** Count the notes of one line or of one table. */
  add(notes: Iterable<string>) {
    for (const note of new Set(notes)) this.#counts.set(note, (this.#counts.get(note) ?? 0) + 1)
  }

  /** The note, or its number such as "[1]". All notes must be counted before. */
  short(note: string) {
    if (note.length < leastLetters || (this.#counts.get(note) ?? 0) < leastTimes) return note
    const number = this.#numbers.get(note) ?? this.#numbers.size + 1
    this.#numbers.set(note, number)
    return `[${number}]`
  }

  /** The notes that have a number. */
  lines() {
    return [...this.#numbers].map(([note, number]) => `[${number}] ${note}`)
  }
}
