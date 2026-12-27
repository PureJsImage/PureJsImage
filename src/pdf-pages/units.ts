/** Units that are clear anywhere. The case counts, because mW is not MW. */
export const units =
  /^(?:[%‰°℃℉]|°[CF]|[kKMG]H[zZ]|[mµμnp]C|[kMGTmµμnp]?(?:Hz|W|V|A|Ω|J|Pa|F)|[kMG]?bit\/s|[kMG]bps|[kMGT]i?B|[kMGT]?Wh|dB(?:m|i|c|d|µV|μV|A|C)?|V[AD]C|(?:kilo|centi|milli)?met(?:er|re)s?|inch(?:es)?|feet|miles|hours|minutes|seconds|days|months|years|[kcmµμn]m[²³]?|[kmµμ]?g|[mµμ]?[lL]|[mµμn]s|mmol|kcal|psi|pp[mb]|rpm|kg|lbs?|oz|USD|EUR|GBP|[kcmµμn]?[mg]?\/[kcmµμ]?(?:m[²³]?|[lLgsh])|W\/m[²³]?|W\/kg|V\/m|A\/m|dBm\/[kM]?Hz)$/u
/** Other uses of these are common, so they count only in some places. */
const letters = /^(?:m[²³]?|[shKNTHS]|min|in|ft|yd|mi|cal|bar|mol|[$€£¥])$/u
export const isUnit = (text: string) => units.test(text) || letters.test(text)
