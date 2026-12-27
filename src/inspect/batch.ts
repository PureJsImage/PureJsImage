import { basename } from 'node:path'
import { throwIfAborted } from '../abort.ts'
import { pngCodec } from '../codec-entries/png.ts'
import { ImageError, invalidInput, limitExceeded } from '../errors.ts'
import { createImageLibraryForPlatform } from '../image-core.ts'
import { nodePlatform } from '../node-platform.ts'
import { checkpoint, digest, type ReportOptions } from './checkpoint.ts'
import {
  collectionInput,
  differences,
  type InventoryEntry,
  scanInputs,
  thumbnailSelection,
} from './collection.ts'
import { enumerate } from './directory.ts'
import { inspectionLimits } from './limits.ts'
import { readPoint } from './native.ts'
import { previewWithPlatform } from './preview.ts'
import { type SheetCell, sheetGrid } from './sheet.ts'
import { relativeName } from './source.ts'

export interface BatchOptions extends ReportOptions {
  /** Read the same native point only in two-dimensional datasets with matching calibrated axes. */
  readonly point?: { readonly x: number; readonly y: number; readonly reference: string }
  /** Runs after a complete per-entry result, including any thumbnail, is durable. */
  readonly onProgress?: (completed: number, total: number) => void
}

interface Product {
  primary: string
  level?: number
  frame?: number
  at?: Readonly<Record<string, number>>
  cell?: SheetCell
  thumbnail?: { path: string; sha256: string }
  previewIssue?: string
  point?: { x: number; y: number; value: number | string; valid: boolean; unit?: string }
  pointIssue?: string
}

function calibrated(entry: InventoryEntry) {
  const dataset = entry.datasets[0]
  return (
    entry.status === 'open' &&
    entry.datasetCount === 1 &&
    dataset?.operations.includes('point') &&
    dataset.components?.[0]?.unit &&
    dataset.axes.length === 2 &&
    dataset.axes.every(
      (axis) =>
        ['x', 'y'].includes(axis.id) &&
        axis.unit &&
        axis.coordinates.type === 'linear' &&
        axis.calibration?.length &&
        !axis.calibration.includes('format-default'),
    )
  )
}

function failureCode(error: unknown) {
  return error instanceof ImageError ? error.code : 'READ_FAILED'
}

export async function scanToFile(root: string, options: BatchOptions) {
  const width = options.width ?? 160
  if (!Number.isSafeInteger(width) || width < 16 || width > 512)
    throw invalidInput('Use a thumbnail width from 16 to 512')
  const { signal, point } = options
  const input = await enumerate(root, options)
  const state = await checkpoint(
    root,
    input.files.map((file) => file.name),
    options,
  )
  // Never authorize a quantitative selection from cached descriptors. Read live
  // calibration and membership even when matching display outputs can be reused.
  const hooks = point ? {} : state.hooks
  const { inventory, sources } = await scanInputs(input.files, options, input.skipped, hooks)
  const entries = inventory.entries
  const referenceName = point && relativeName(point.reference)
  const reference = referenceName && entries.find((entry) => entry.primary === referenceName)
  if (
    point &&
    (!reference ||
      !calibrated(reference) ||
      !Number.isSafeInteger(point.x) ||
      !Number.isSafeInteger(point.y) ||
      point.x < 0 ||
      point.y < 0 ||
      point.x >= (reference.datasets[0]?.width ?? 0) ||
      point.y >= (reference.datasets[0]?.height ?? 0))
  )
    throw invalidInput(
      'Choose an in-bounds "point" and a calibrated scalar "point.reference" from this inventory',
    )
  const products: Product[] = []
  const n = Math.min(entries.length, 16)
  const cols = Math.ceil(Math.sqrt(n))
  const limit = inspectionLimits(options.limits).maxWorkingBytes
  if (state.overview && !n) throw invalidInput('Select at least one file to create a sheet')
  const grid =
    state.overview && sheetGrid(n, cols * (width + 2), Math.ceil(n / cols) * (width + 2), limit)
  const images = createImageLibraryForPlatform([pngCodec], nodePlatform)
  let totalBytes = 0
  let imagesWritten = 0
  let samples = 0
  const abort = signal ? { signal } : {}
  for (const [index, entry] of entries.entries()) {
    throwIfAborted(signal)
    const panel = grid && index < n ? grid : undefined
    if (!point && !options.thumbnails && !panel) break
    const { name, companions, input: source } = collectionInput(entry.primary, sources)
    const common = {
      name,
      companions,
      ...abort,
      ...(options.limits ? { limits: options.limits } : {}),
    }
    const product: Product = { primary: entry.primary }
    if (point && reference) {
      const mismatch = differences(reference, entry)
      if (!calibrated(entry))
        product.pointIssue = 'Choose one calibrated X/Y scalar dataset with units.'
      else if (mismatch.length)
        product.pointIssue = `Choose a reference with matching ${mismatch.join(', ')}.`
      else {
        try {
          const { x, y } = point
          const result = await readPoint(source, { ...common, x, y })
          product.point = {
            x,
            y,
            value: result.value,
            valid: result.valid,
            ...(result.unit ? { unit: result.unit } : {}),
          }
          samples++
        } catch (error) {
          throwIfAborted(signal)
          product.pointIssue = failureCode(error)
        }
      }
    }
    if (panel || options.thumbnails) {
      const settings = thumbnailSelection(entry, width)
      if (!settings) {
        product.previewIssue =
          entry.status === 'open'
            ? (entry.message ?? 'Choose a dataset and display plane.')
            : entry.code
      } else {
        if ('level' in settings && settings.level !== undefined) product.level = settings.level
        if ('at' in settings && settings.at) product.at = settings.at
        if ('frame' in settings && settings.frame !== undefined) product.frame = settings.frame
        const thumb = options.thumbnails ? await state.thumbnail(entry, settings) : undefined
        let bytes: Uint8Array | undefined = thumb?.reused
        if (!bytes) {
          try {
            const result = await previewWithPlatform(
              source,
              { ...common, ...settings },
              nodePlatform,
            )
            bytes = result.bytes
            if (result.damage) product.previewIssue = result.damage.message
          } catch (error) {
            throwIfAborted(signal)
            product.previewIssue = failureCode(error)
          }
        }
        if (bytes) {
          totalBytes += bytes.byteLength
          if (totalBytes > 256 * 1024 * 1024)
            throw limitExceeded('Thumbnail outputs exceed 256 MiB. Select fewer files.')
          if (thumb) {
            if (!thumb.reused) await thumb.publish(bytes, !!product.previewIssue)
            product.thumbnail = { path: thumb.path, sha256: digest(bytes) }
            imagesWritten++
          }
          if (panel) {
            const image = await images.open(bytes, {
              ...abort,
              limits: { maxWidth: width, maxHeight: width, maxPixels: width * width },
            })
            const pixels = await image
              .resize({ width, height: width, fit: 'inside', kernel: 'nearest' })
              .flatten({ background: '#ffffff' })
              .convertPixelFormat({ format: 'rgb8' })
              .toRaw(abort)
            product.cell = panel.place(index, pixels, !!product.previewIssue)
          }
        }
      }
      if (panel && !product.cell) product.cell = panel.place(index)
    }
    products.push(product)
    options.onProgress?.(index + 1, entries.length)
  }
  await input.verify()
  throwIfAborted(signal)
  let overview: { path: string; sha256: string; shown: number; omitted: number } | undefined
  if (options.contactSheet && grid && state.overview) {
    const png = await images
      .fromRaw(grid.data, {
        width: grid.width,
        height: grid.height,
        format: 'rgb8',
        ownership: 'borrow',
      })
      .png()
      .toUint8Array(abort)
    const hash = digest(png)
    if (!state.overview.bytes || digest(state.overview.bytes) !== hash)
      await state.overview.publish(png, hash)
    overview = {
      path: basename(options.contactSheet),
      sha256: hash,
      shown: n,
      omitted: entries.length - n,
    }
  }
  const result = {
    ...inventory,
    implementation: state.implementation,
    ...(products.length ? { products } : {}),
    ...(point ? { point: { reference: referenceName, x: point.x, y: point.y } } : {}),
    ...(options.thumbnails || overview
      ? {
          preview: {
            width,
            selection: 'middle-index',
            normalization: 'independent',
            enlargement: 'nearest on sheet',
          },
        }
      : {}),
    ...(overview ? { overview } : {}),
  }
  const serialized = `${JSON.stringify(result)}\n`
  if (!state.report.bytes || digest(state.report.bytes) !== digest(serialized))
    await state.report.publish(serialized, state.implementation)
  return {
    schemaVersion: 1,
    output: options.output,
    summary: inventory.summary,
    reused: state.reuse(),
    thumbnails: imagesWritten,
    samples,
    ...(overview ? { overview } : {}),
    issues: products.filter((p) => p.pointIssue || p.previewIssue).length,
  }
}
