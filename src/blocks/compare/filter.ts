import type { Area } from '../../engine/types.ts'
import type { OperationJsonObject } from '../../json-value.ts'
import { isObject } from '../other.ts'

export interface Filter {
  ignore: Area[]
  tolerance: number
}
export function filterOf(values: OperationJsonObject): Filter {
  const ignore: Area[] = []
  if (Array.isArray(values.ignore))
    for (const area of values.ignore) {
      if (isObject(area))
        ignore.push({
          x: Number(area.x),
          y: Number(area.y),
          width: Number(area.width),
          height: Number(area.height),
        })
    }
  return { ignore, tolerance: Number(values.tolerance ?? 0) }
}
export function ignored(boxes: Area[], x: number, y: number) {
  for (const b of boxes)
    if (x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height) return true
  return false
}
