import type {
  InspectedDataset,
  Inspection,
  Inventory,
  InventoryEntry,
  PointResult,
  PreviewOptions,
  PreviewResult,
} from 'purejsimage/inspect'

const sampleNames = ['photo', 'hela', 'header', 'apple', 'leica', 'jxl', 'collection'] as const
export type Sample = (typeof sampleNames)[number]
export function isSample(value: unknown): value is Sample {
  return sampleNames.some((name) => name === value)
}
export type Source = Sample | 'local' | 'control'
export interface LocalFile {
  name: string
  input: File
}
export interface Pixel {
  x: number
  y: number
}

export interface Settings {
  edge: number
  format: 'png' | 'jpeg'
  palette?: PreviewOptions['palette']
  at: Record<string, number>
  frame?: number
  level?: number
  points: Pixel[]
}

export type Command =
  | { action: 'example'; sample: Sample }
  | { action: 'files'; files: LocalFile[] }
  | { action: 'browse'; page: number }
  | { action: 'show'; primary: string; dataset?: number }
  | { action: 'change'; settings: Settings }

export const pageSize = 12

/** Position of the horizontal (0) or vertical (1) display axis in the axes of a dataset. */
export function planeIndex({ axes, plane }: InspectedDataset, side: 0 | 1) {
  return axes.findIndex(({ id }) => id === plane?.[side])
}

export interface Item {
  primary: string
  source: Source
  inCollection: boolean
  members: number
  size: number
  inspection: Inspection
  dataset?: InspectedDataset
}

export interface View extends Item {
  settings?: Settings
  preview?: Omit<PreviewResult, 'bytes'>
  blob?: Blob
  points: PointResult[]
  notice?: string
}

export type Reply =
  | { type: 'view'; view: View }
  | {
      type: 'list'
      summary: Inventory['summary']
      page: number
      entries: readonly InventoryEntry[]
      inventory: Blob
      demo: boolean
      skipped: Inventory['skipped']
    }
  | { type: 'thumb'; primary: string; blob?: Blob; issue?: string; plane?: string }
  | { type: 'failure'; message: string }

export function selection(view: Item, settings: Settings) {
  return {
    ...(view.inspection.datasetCount > 1 && view.dataset ? { dataset: view.dataset.index } : {}),
    ...(Object.keys(settings.at).length ? { at: settings.at } : {}),
    ...(settings.frame === undefined ? {} : { frame: settings.frame }),
    ...(settings.level === undefined ? {} : { level: settings.level }),
  }
}

export function display(settings: Settings) {
  return {
    width: settings.edge,
    height: settings.edge,
    format: settings.format,
    ...(settings.palette ? { palette: settings.palette } : {}),
  }
}

export function heightMap(item: Item) {
  return (
    item.inspection.reader?.id === 'purejsimage/gsf' && item.dataset?.components?.[0]?.unit === 'm'
  )
}
