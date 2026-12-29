// Only the general entry opens spectral files. Both entries measure pixels in PDF figures.
export const spectral = {
  ratios: () => import('./ratio.ts'),
  measurements: () => import('./measurement.ts'),
}
export type Spectral = typeof spectral
