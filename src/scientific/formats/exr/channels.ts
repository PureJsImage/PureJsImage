interface Named {
  readonly descriptor: {
    readonly axes?: readonly {
      readonly kind: string
      readonly entries?: readonly { readonly name?: string }[]
    }[]
  }
}

// A file can name a channel with any text. Reports repeat only the usual names, with one plain word before a dot.
const usualChannel =
  /^(?:[A-Za-z]{1,16}\.)?(?:[RGBAYZNUVXrgbayznuvx]|A[RGB]|[RB]Y|ZBack|red|green|blue)$/u

export function exrChannelNames(datasets: readonly Named[]) {
  return new Set(
    datasets.flatMap(({ descriptor }) =>
      (descriptor.axes ?? []).flatMap((axis) =>
        axis.kind === 'channel' ? (axis.entries ?? []).map((entry) => entry.name ?? '') : [],
      ),
    ),
  )
}

/** The channel names of an OpenEXR file as a sentence, for messages. */
export function exrChannels(datasets: readonly Named[]) {
  const names = exrChannelNames(datasets)
  const usual = [...names].filter((name) => usualChannel.test(name))
  const shown = usual.slice(0, 24)
  const others = names.size - shown.length
  const list = [
    ...shown,
    ...(others
      ? [`${others} ${shown.length ? 'other' : 'unusual'} name${others === 1 ? '' : 's'}`]
      : []),
  ]
  const example = usual.includes('Z') ? 'Z' : shown[0]
  return `The channels are ${list.join(', ')}.${example ? ` Choose one by its name, such as "channel": "${example}".` : ' Choose one by its index.'}`
}
