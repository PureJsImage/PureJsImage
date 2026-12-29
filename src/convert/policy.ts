import { unsupportedOperation } from '../errors.ts'
import type { Change, PictureFormat } from '../programs/types.ts'
import type { Picture } from './encode.ts'
import type { Held } from './metadata.ts'
import type { Upload } from './upload.ts'

export interface PhotoPolicy {
  readonly colorOutput?: 'preserve' | 'srgb'
  readonly allowOriginal: boolean
  apply(image: Picture, format: PictureFormat): Picture
  changes(held: Held): readonly Change[]
}

/** Check the selected source and recipe before copying bytes or opening an encoder for a trial. */
export async function preparePolicy(_input: Upload): Promise<PhotoPolicy | undefined> {
  throw unsupportedOperation('Not ready yet.')
}
