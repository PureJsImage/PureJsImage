import type { Table } from '../table.ts'
import type { Changes } from './changes.ts'
import type { Everywhere } from './scan.ts'

/** What differs everywhere, seen from this picture. The first picture of the numbers is this one. */
function wholePicture({ brighter, contrast, warmer, uneven, sharper, gray }: Everywhere) {
  const is = [
    ...(Math.abs(brighter) > 5 ? [brighter > 0 ? 'darker' : 'brighter'] : []),
    ...(Math.abs(warmer) > 6 ? [warmer > 0 ? 'cooler in color' : 'warmer in color'] : []),
    ...(Math.abs(sharper) > 0.1 ? [sharper > 0 ? 'sharper' : 'less sharp'] : []),
  ]
  const has = Math.abs(Math.log(contrast)) > 0.1 ? `${contrast > 1 ? 'less' : 'more'} contrast` : ''
  const last = is.length > 1 ? ` and ${is.pop()}` : ''
  const colors = 'has no colors, so a change of color alone is not listed'
  return [
    is.length
      ? `This picture is ${is.join(', ')}${last} than "with"${has ? `, and it has ${has}` : ''}`
      : has
        ? `This picture has ${has} than "with"`
        : 'The two pictures differ a little everywhere',
    ...(uneven > 12 ? ['The light also differs from one part to another'] : []),
    'The list of places leaves this out, and the first row counts it',
    ...(gray ? [`${gray === 1 ? 'This picture' : 'The picture "with"'} ${colors}`] : []),
  ].join('. ')
}

/** What would be in the list, tried on this pair. Thinner and weaker changes have no promise. */
function markText({ noise, more }: Changes, resized: boolean) {
  if (more) return 'The list is full, so smaller changes can be missing'
  const mark = noise?.mark
  if (!mark) return 'How small a change can be and still be listed could not be measured here'
  const { side, levels, edge } = mark
  return `A solid mark of ${side} x ${side} pixels${resized ? ' of this picture' : ''}${edge ? `, at least ${edge} pixels from the edge,` : ''} that is ${levels} of 255 levels darker or lighter should show at about 95 of 100 places in the area compared. This estimate excludes ignored regions. Thin lines, weaker marks and changes of color alone can be missed`
}

/** Where the changes are when most pixels differ. Empty when every difference counts. */
export function reportText(found: Changes, table: Table) {
  const { noise, more } = found
  if (!noise) return ''
  const [whole, ...changes] = table.rows()
  const boxes = changes.map(({ x, y, width, height }) => `${width} x ${height} at (${x}, ${y})`)
  const places = boxes.length
  const { scans, level } = noise
  const resized = whole?.scale !== undefined && whole.scale !== 1
  return [
    ...(scans ? [wholePicture(scans.everywhere)] : []),
    places
      ? `Likely changes in ${more ? 'at least ' : ''}${places} ${places === 1 ? 'place' : 'places'}. Check ${boxes.join(', ')}`
      : `No local change stands out from ${scans ? 'that' : 'compression, resizing or a small brightness shift'}`,
    `Estimated noise level ${level} out of 255`,
    ...(resized && places && !scans ? ['Sharp edges can look changed after resizing'] : []),
    markText(found, resized),
    `Set tolerance to 0 to ${scans ? 'count every difference' : 'see weaker differences'}`,
  ].join('. ')
}
