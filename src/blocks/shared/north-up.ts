import type { EngineImage } from '../../engine/types.ts'

/** Some of its rows can only be read from top to bottom. */
export const onlyDown = ({ forward, inputs }: EngineImage): boolean =>
  forward === true || inputs.some(onlyDown)
