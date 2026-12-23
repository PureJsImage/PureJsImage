/** The engine of Safari on a Mac. It uses the image decoders and keyboard settings of macOS. */
export const isMacWebKit = (browserName: string) =>
  browserName === 'webkit' && process.platform === 'darwin'

/** Tab skips links and buttons in Safari on a Mac. Option and Tab stops at them. */
export const tabKey = (browserName: string) => (isMacWebKit(browserName) ? 'Alt+Tab' : 'Tab')
