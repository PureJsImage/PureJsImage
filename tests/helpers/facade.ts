import sharp from 'sharp'

const pane = (x: number, y: number, change = '') =>
  `<g transform="translate(${x},${y})"><rect width="110" height="130" fill="#f5f1e8"/>
  <rect x="10" y="10" width="40" height="50" fill="#3b536b"/>
  <rect x="60" y="10" width="40" height="50" fill="#4d6785"/>
  <rect x="10" y="70" width="40" height="50" fill="#2e4058"/>
  <rect x="60" y="70" width="40" height="50" fill="#3b536b"/>${change}</g>`

/** A house front with six columns and three rows of equal windows. One can have a `change`. */
export function facade(change = '') {
  let body = '<rect width="1200" height="640" fill="#b97a5b"/>'
  for (let i = 0; i < 18; i++)
    body += pane(60 + (i % 6) * 190, 50 + Math.floor(i / 6) * 190, i === 8 ? change : '')
  return sharp(Buffer.from(`<svg width="1200" height="640">${body}</svg>`))
    .removeAlpha()
    .jpeg({ quality: 88 })
    .toBuffer()
}

/** The window in the third column of the second row, with some of the wall. */
export const window = { left: 420, top: 220, width: 150, height: 170 }
