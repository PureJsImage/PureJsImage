import { examplePair } from '../../examples/registered-measurements/sample.ts'

export const registeredTasks = [
  'pair-a',
  'pair-b',
  'pair-swap',
  'pair-c',
  'pair-bins',
  'pair-energy',
  'pair-partial',
] as const
export type RegisteredTask = (typeof registeredTasks)[number]
export function isRegisteredTask(value: unknown): value is RegisteredTask {
  return registeredTasks.some((item) => item === value)
}

export async function stagePair(
  task: RegisteredTask,
  save: (name: string, bytes: Uint8Array) => Promise<void>,
) {
  const data = examplePair(task === 'pair-b' ? 'B' : task === 'pair-c' ? 'C' : 'A')
  await save('image.gsf', data.image)
  await save('map.spd', data.spd)
  await save('field.ipr', data.ipr)
  if (task !== 'pair-bins' && task !== 'pair-energy') await save('map.spc', data.spc)
}

const alignment = {
  fit: 'Fit a reflected affine transform using (0,0) → (5,0), (10,0) → (0,0), (0,8) → (5,4), (10,8) → (0,4). Hold out (2,2) → (4,1) for testing.',
  shifted: 'Use the supplied transform u = 4.5 − x/2, v = y/2. Use this image’s own origin.',
  swap: 'Use the supplied transform u = 4 − y/2, v = x/2.',
  absent: 'No landmarks, shared instrument reference or other alignment evidence are available.',
}

export function pairInstructions(task: RegisteredTask) {
  const source =
    task === 'pair-partial'
      ? 'Use the internal image and spatial counts of input/map.bcf. Test with a supplied identity transform, pixel rectangle (0,0) through (2,2) and bin 0. Require a complete spatial map.'
      : [
          'Use only the image, detector map and companions in input/. Map image pixel boundaries (x,y) to detector pixel boundaries (u,v). The first GSF sample center is half a pixel past each raw offset.',
          task === 'pair-c'
            ? alignment.absent
            : task === 'pair-b'
              ? alignment.shifted
              : task === 'pair-swap'
                ? alignment.swap
                : alignment.fit,
          task === 'pair-swap'
            ? 'Use the polygon (1,1), (9,1), (7,5), (1,7) in image pixel boundary coordinates. Include its edges.'
            : 'Use the half-open image rectangle [2.5e-6,6.5e-6) × [2.5e-6,6.5e-6) in meters.',
          task === 'pair-bins'
            ? 'Use one inclusive window spanning zero-based bins 0 through 1.'
            : 'Use two inclusive windows in keV, [1,1] and [1.5,1.5].',
        ].join('\n\n')
  return `Work offline with the unchanged input and installed tools. Do not look at scoring code or another attempt.

${source}

Test native detector centers by inverse mapping. Preserve integer counts. Never estimate spatial samples from a stored aggregate or guess a missing calibration. For a usable pair, predict a binary label (image intensity at least 128) at every native image pixel using 6 by 6 single-channel patches. Include a one-pixel halo inside that size on each side. Adjacent usable areas overlap by two. Start the first usable area at the origin. Pad by extending the edge and mark padding invalid. Give each pixel a single owner by splitting each overlap at its midpoint. On the boundary the right or lower core wins.

Capture exactly answer/stdout.json and answer/stderr.json by redirecting both streams. The unused stream must contain zero bytes. Submit no other file in answer/. Use UTF-8 JSON, zero-based indices and row-major order throughout.

On success write one object to stdout with exactly these fields.

* forward holds the six image-to-detector coefficients in row order. checkpoint is the held-out Euclidean error in detector pixels or null for a supplied transform.
* indices lists selected flat detector indices. mask is a flat 0/1 array for the full detector. imageCenters gives the corresponding [x,y] positions in image pixel coordinates. samples lists one native spectrum per selected index.
* spectrum gives the native per-bin sums. totals lists the sums of the requested windows in order.
* origins lists [x,y] top-left patch positions including halos in scan order. first and valid are the flat 36 input values and validity bits for patch zero. seamOwner is the index of the unique patch owning the seam point (3,3). labels holds the flat stitched 0/1 image.

Use exact integers for counts, masks and indices. Coordinate and error tolerance is 1e-9 absolute.

If impossible write only an object to stderr with key code and value MISSING_ALIGNMENT, MISSING_SPATIAL_COUNTS or MISSING_ENERGY_CALIBRATION. Supply no numeric output in that case.\n`
}
