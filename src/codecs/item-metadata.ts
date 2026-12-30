import type { SourcePicture } from '../convert/types.ts'
import type { IsobmffMeta } from './isobmff.ts'

type Property =
  | { type: 'ispe'; width: number; height: number }
  | { type: 'auxC'; auxiliaryType: string }
  | { type: string }

function auxiliary(type: string): SourcePicture['role'] {
  switch (type) {
    case 'urn:mpeg:hevc:2015:auxid:1':
    case 'urn:mpeg:mpegB:cicp:systems:auxiliary:alpha':
      return 'alpha'
    case 'urn:mpeg:hevc:2015:auxid:2':
    case 'urn:mpeg:mpegB:cicp:systems:auxiliary:depth':
      return 'depth'
    case 'urn:com:apple:photo:2020:aux:hdrgainmap':
      return 'gain-map'
    default:
      return 'other'
  }
}

/** A grid owns its tiles. A tone map refers to two images, the base and the gain map. */
export function* itemPictures(meta: IsobmffMeta<Property>, primary = meta.primaryItemId) {
  const hidden = new Set<number>()
  const roles = new Map<number, SourcePicture['role']>()
  const linked = new Set<number>()
  for (const { type, fromItemId: id, toItemIds: targets } of meta.references) {
    const item = meta.items.get(id)
    if (type === 'dimg') {
      if (item?.type === 'tmap') {
        const [base, map] = targets
        if (base === primary && map !== undefined && targets.length === 2)
          roles.set(map, 'gain-map')
      } else if (item?.type === 'grid' || item?.type === 'iden' || item?.type === 'iovl') {
        for (const tile of targets) hidden.add(tile)
      }
    } else if (targets.some((target) => meta.items.has(target))) {
      if (type === 'thmb') roles.set(id, 'preview')
      if (type === 'auxl') linked.add(id)
    }
  }
  for (const { id, type } of meta.items.values()) {
    if (id !== primary && hidden.has(id)) continue
    if (!['hvc1', 'hev1', 'av01', 'grid', 'iden', 'unci', 'iovl', 'jpeg', 'j2k1'].includes(type))
      continue
    let role = roles.get(id) ?? 'other'
    let width = 0
    let height = 0
    for (const { index } of meta.associations.get(id) ?? []) {
      const p = meta.properties[index - 1]
      if (p && 'width' in p) {
        width = p.width
        height = p.height
      }
      if (p && 'auxiliaryType' in p && typeof p.auxiliaryType === 'string' && linked.has(id))
        role = auxiliary(p.auxiliaryType)
    }
    if (id === primary) role = 'main'
    yield { id, role, width, height }
  }
}
