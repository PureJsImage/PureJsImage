import {
  analysisCropOperationId,
  analysisGaussianBlurOperationId,
  analysisThresholdOperationId,
  scientificDatasetCharacteristics,
  scientificDatasetValueTypeId,
} from '../analysis/builtin-dataset-operations.ts'
import { analysisStatisticsOperationId } from '../analysis/builtin-result-operations.ts'
import { createBuiltInAnalysisBundle } from '../analysis/builtins.ts'
import { analysisConnectedComponentsOperationId } from '../analysis/connected-components.ts'
import { createAnalysisController } from '../analysis/controller.ts'
import { validateResultCollection, validateTableResult } from '../analysis/result.ts'
import { createTileRuntime } from '../analysis/tile-runtime.ts'
import { invalidInput } from '../errors.ts'
import type { OperationJsonObject } from '../operations/descriptor.ts'
import type { CropOptions } from '../pipeline.ts'
import type { ScientificDataset } from '../scientific/dataset.ts'
import type { Grid } from './grid.ts'
import { Table, type TableColumn } from './table.ts'

const mib = 1024 * 1024

function isDataset(value: unknown): value is ScientificDataset {
  return (
    typeof value === 'object' &&
    value !== null &&
    'descriptor' in value &&
    'readPlane' in value &&
    typeof value.readPlane === 'function'
  )
}

const plane = ({ axes }: Grid) => ({ displayAxes: axes, fixedIndices: [] })

/** Run the existing analysis operations. One plan per block, so a failure names its step. */
export function analysisGraph(bytes: number, tileSize: number, signal?: AbortSignal) {
  const runtime = createTileRuntime({
    limits: {
      maxConcurrency: 1,
      maxTotalManagedBytes: bytes,
      maxOperationWorkingBytes: Math.floor(bytes / 2),
      maxCacheBytes: Math.min(32 * mib, Math.floor(bytes / 4)),
    },
  })
  const options = signal ? { signal } : {}
  const cleanup: (() => void | Promise<void>)[] = []

  async function run(
    { dataset }: Grid,
    id: string,
    parameters: OperationJsonObject,
    outputs: readonly string[],
  ) {
    const controller = createAnalysisController({
      ...createBuiltInAnalysisBundle({
        descriptor: dataset.descriptor,
        runtime,
        tileWidth: tileSize,
        tileHeight: tileSize,
      }),
      library: { version: '1', buildFingerprint: 'purejsimage-blocks' },
    })
    const plan = await controller.planGraph(
      {
        schemaVersion: 1,
        inputs: [{ name: 'image', valueType: { id: scientificDatasetValueTypeId, version: 1 } }],
        nodes: [
          {
            id: 'step',
            operation: { id, version: 1 },
            inputs: [{ port: 'dataset', source: { kind: 'input', input: 'image' } }],
            parameters,
          },
        ],
        outputs: outputs.map((name) => ({
          name,
          source: { kind: 'node', nodeId: 'step', output: name },
        })),
      },
      {
        bindings: {
          image: {
            value: dataset,
            identity: {
              kind: 'application-defined',
              namespace: 'purejsimage.blocks',
              value: runtime.allocateIdentityScope('image'),
            },
            characteristics: scientificDatasetCharacteristics(dataset),
          },
        },
        ...options,
      },
    )
    cleanup.push(() => plan.dispose())
    const execution = await controller.executeGraph(plan, options).result
    cleanup.push(() => execution.release())
    return execution.outputs
  }

  async function image(grid: Grid, id: string, parameters: OperationJsonObject) {
    const output = (await run(grid, id, parameters, ['dataset'])).get('dataset')
    if (!isDataset(output)) throw invalidInput('The operation returned no image')
    return output
  }

  return {
    /** Keep a rectangle given in pixels of this grid. */
    async crop(grid: Grid, area: CropOptions): Promise<Grid> {
      const { x, y, width, height } = area
      const parameters = { displayAxes: grid.axes, x, y, width, height }
      const dataset = await image(grid, analysisCropOperationId, parameters)
      return { ...grid, dataset, width, height, x: grid.x + x, y: grid.y + y }
    },

    async blur(grid: Grid, sigma: number, component: number): Promise<Grid> {
      const { ranges, ...rest } = grid
      const range = ranges?.[component]
      const parameters = { ...plane(grid), sigma, component }
      const dataset = await image(grid, analysisGaussianBlurOperationId, parameters)
      return { ...rest, dataset, ...(range ? { ranges: [range] } : {}) }
    },

    async threshold(grid: Grid, mode: 'above' | 'below', value: number, component: number) {
      const dataset = await image(grid, analysisThresholdOperationId, {
        mode: mode === 'above' ? 'greater-than' : 'less-than',
        threshold: value,
        component,
      })
      const result: Grid = { ...grid, dataset, ranges: [[0, 1]] }
      return result
    },

    /** Measure objects. The labels are read again from the image when requested. */
    async objects(grid: Grid, connectivity: number, component: number) {
      const parameters = { ...plane(grid), connectivity, component }
      const outputs = ['objects', 'labels']
      const result = await run(grid, analysisConnectedComponentsOperationId, parameters, outputs)
      const labels = result.get('labels')
      if (!isDataset(labels)) throw invalidInput('The operation returned no labels')
      return { table: objectTable(result.get('objects'), grid), labels }
    },

    async statistics(grid: Grid, component: number) {
      const parameters = { ...plane(grid), component }
      const outputs = ['statistics']
      const result = await run(grid, analysisStatisticsOperationId, parameters, outputs)
      return statisticsTable(result.get('statistics'), grid)
    },

    /** Release every result, then the tiles. The first failure is reported after all have run. */
    async close(): Promise<void> {
      const release = cleanup.pop()
      if (!release) return runtime.dispose()
      try {
        await release()
      } finally {
        await this.close()
      }
    },
  }
}

/** A rectangle of grid pixels as whole full-resolution pixels. */
export function sourceRectangle(grid: Grid, { x, y, width, height }: CropOptions): CropOptions {
  const left = Math.floor((grid.x + x) * grid.scaleX)
  const top = Math.floor((grid.y + y) * grid.scaleY)
  return {
    x: left,
    y: top,
    width: Math.ceil((grid.x + x + width) * grid.scaleX) - left,
    height: Math.ceil((grid.y + y + height) * grid.scaleY) - top,
  }
}

/**
 * The operation counts pixels from the image it received. Move those columns to the source image
 * here, and only here. The operation has already moved and scaled the physical columns.
 */
function objectTable(value: unknown, grid: Grid) {
  const { rowCount, columns } = validateTableResult(value)
  const { axes, scaleX, scaleY } = grid
  const input = new Map<string, TableColumn>()
  for (const column of columns) {
    if (column.kind !== 'numeric') continue
    const { name, unit, values } = column
    if (values instanceof Float64Array || values instanceof Uint32Array)
      input.set(name, { name, values, ...(unit ? { unit } : {}) })
  }
  const values = (name: string) => {
    const column = input.get(name)
    if (!column) throw invalidInput(`The object table has no ${name}`)
    return column.values
  }
  const box = {
    x: values('boundingBoxX'),
    y: values('boundingBoxY'),
    width: values('boundingBoxWidth'),
    height: values('boundingBoxHeight'),
  }
  const x = new Float64Array(rowCount)
  const y = new Float64Array(rowCount)
  const width = new Float64Array(rowCount)
  const height = new Float64Array(rowCount)
  for (let i = 0; i < rowCount; i++) {
    const area = sourceRectangle(grid, {
      x: box.x[i] ?? 0,
      y: box.y[i] ?? 0,
      width: box.width[i] ?? 0,
      height: box.height[i] ?? 0,
    })
    x[i] = area.x
    y[i] = area.y
    width[i] = area.width
    height[i] = area.height
  }
  const scaled = (name: string, scale: number, offset = 0): TableColumn => ({
    name,
    values: Float64Array.from(values(name), (item) => (item + offset) * scale),
    unit: name === 'pixelArea' ? 'pixel²' : 'pixel',
  })
  const pixel = (name: string, values: Float64Array): TableColumn => ({
    name,
    values,
    unit: 'pixel',
  })
  const copied = (name: string): TableColumn => ({ ...input.get(name), name, values: values(name) })
  // The shape columns need one scale. Levels keep the proportions of the source up to rounding.
  const scale = Math.sqrt(scaleX * scaleY)
  return new Table(
    rowCount,
    [
      copied('label'),
      pixel('x', x),
      pixel('y', y),
      pixel('width', width),
      pixel('height', height),
      scaled('centroidX', scaleX, grid.x),
      scaled('centroidY', scaleY, grid.y),
      copied('pixelCount'),
      scaled('pixelArea', scaleX * scaleY),
      scaled('equivalentCircularDiameter', scale),
      scaled('majorAxisLength', scale),
      scaled('minorAxisLength', scale),
      copied('aspectRatio'),
      copied('orientationRadians'),
      ...[...input.keys()].filter((name) => name.startsWith('physical')).map(copied),
    ],
    axes,
  )
}

function statisticsTable(value: unknown, grid: Grid) {
  const { results } = validateResultCollection(value)
  const area = sourceRectangle(grid, { x: 0, y: 0, width: grid.width, height: grid.height })
  const rectangle = (['x', 'y', 'width', 'height'] as const).map(
    (name): TableColumn => ({ name, values: Float64Array.of(area[name]), unit: 'pixel' }),
  )
  const measured = results.map(({ name, result }): TableColumn => {
    if (result.kind !== 'scalar') throw invalidInput(`Expected one number for ${name}`)
    const { value, unit } = result
    return { name, values: Float64Array.of(value), ...(unit ? { unit } : {}) }
  })
  return new Table(1, [...rectangle, ...measured], grid.axes)
}
