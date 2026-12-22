import type { GeoTiffProfile } from '../geotiff.ts'

export const gdalItem = (
  profile: Pick<GeoTiffProfile, 'gdalMetadata'>,
  component: number,
  names: readonly string[],
): string | undefined => {
  const selected =
    profile.gdalMetadata.find(
      ({ name, role, sample }) =>
        sample === component && names.includes((role ?? name).toUpperCase()),
    ) ??
    profile.gdalMetadata.find(
      ({ name, role, sample }) =>
        sample === undefined && names.includes((role ?? name).toUpperCase()),
    )
  return selected?.value.trim() || undefined
}

const finiteGdalNumber = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

export function gdalValues(profile: Pick<GeoTiffProfile, 'gdalMetadata'>, component: number) {
  const unit = gdalItem(profile, component, ['UNITTYPE', 'UNIT'])
  const declared = finiteGdalNumber(gdalItem(profile, component, ['SCALE', 'SCALE_FACTOR']))
  const offset = finiteGdalNumber(gdalItem(profile, component, ['OFFSET', 'ADD_OFFSET']))
  const vegetation =
    /^(?:NDVI|EVI)$/iu.test(unit ?? '') ||
    /(?:^| )(NDVI|EVI)$/iu.test(gdalItem(profile, component, ['DESCRIPTION']) ?? '')
  const corrected =
    vegetation &&
    declared === 10000 &&
    profile.gdalMetadata.some(
      ({ name, value }) =>
        /^(?:SHORTNAME|LOCALGRANULEID|IDENTIFIER_PRODUCT_DOI|PRODUCT_NAME)$/iu.test(name) &&
        /(?:^|\/)(?:MOD|MYD)13[A-Z0-9]*(?:\.|$)/iu.test(value.trim()),
    )
  return { unit, scale: corrected ? 0.0001 : declared, offset, corrected }
}
