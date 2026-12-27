import { invalidInput } from '../../errors.ts'
import { createHdf5ContainerReader, openHdf5Document } from '../formats/hdf5-reader.ts'
import { netcdf4CFVariables } from '../formats/netcdf4-cf.ts'
import { imageReader, type ScientificOpenContext, type ScientificReader } from '../reader.ts'
import { storedNetcdf4Variables } from './netcdf4-bridge.ts'

export const netcdf4Reader: ScientificReader = Object.freeze({
  ...createHdf5ContainerReader(
    'netcdf4',
    'NetCDF-4',
    ['nc', 'nc4', 'netcdf'],
    ['application/x-netcdf'],
    '1.1.0',
  ),
  [imageReader]: () => createNetcdf4Reader({ coordinates: true }),
})
export const netcdf4ReaderDescriptor = netcdf4Reader.descriptor

export interface Netcdf4ReaderOptions {
  /** Read dimension scales, apply CF packing and replace declared missing values with NaN. */
  readonly decodeCF?: boolean
  /**
   * Keep the stored samples and add the coordinates, units and fill marker that the file declares.
   * An axis whose coordinates cannot be used keeps its indices.
   */
  readonly coordinates?: boolean
  /** Maximum number of coordinate values read at open. Defaults to 65,536. */
  readonly maxCoordinateValues?: number
}

export const createNetcdf4Reader = (
  options: Readonly<Netcdf4ReaderOptions> = {},
): ScientificReader => {
  const maximum = options.maxCoordinateValues ?? 65_536
  if (!Number.isSafeInteger(maximum) || maximum < 1)
    throw invalidInput('NetCDF-4 maxCoordinateValues must be a positive integer')
  const { decodeCF = false, coordinates = false } = options
  if (typeof decodeCF !== 'boolean') throw invalidInput('NetCDF-4 decodeCF must be a boolean')
  if (typeof coordinates !== 'boolean') throw invalidInput('NetCDF-4 coordinates must be a boolean')
  if (!decodeCF && !coordinates) return netcdf4Reader
  // Tile and analysis caches key by the reader version and variable path. Raw
  // and decoded values can have the same sample type but different contents.
  const descriptor = Object.freeze({
    ...netcdf4ReaderDescriptor,
    version: `${netcdf4ReaderDescriptor.version}+${decodeCF ? 'cf' : 'coordinates'}`,
    capabilities: Object.freeze({
      ...netcdf4ReaderDescriptor.capabilities,
      ...(decodeCF ? { decodeCF } : { coordinates }),
    }),
  })
  return Object.freeze({
    ...netcdf4Reader,
    [imageReader]: undefined,
    descriptor,
    open(context: Readonly<ScientificOpenContext>) {
      return openHdf5Document(context, descriptor, (file, readOptions, leftOut) =>
        (decodeCF ? netcdf4CFVariables : storedNetcdf4Variables)(
          file,
          context.primary.id,
          maximum,
          readOptions,
          leftOut,
        ),
      )
    },
  })
}
