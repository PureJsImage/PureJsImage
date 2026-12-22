import { invalidInput } from './errors.ts'
import type { ImageSource } from './source.ts'
import type {
  ContentSourceIdentity,
  LocalFileSourceIdentity,
  RemoteSourceIdentity,
  SessionSourceIdentity,
  SourceIdentity,
} from './source-identity-contract.ts'
import {
  createSourceSessionIdentity,
  inheritImageSourceIdentity,
} from './source-identity-contract.ts'

export const validSize = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const nonEmpty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0

export function normalizeSourceIdentity(
  identity: ContentSourceIdentity,
  expectedSize?: number,
): ContentSourceIdentity
export function normalizeSourceIdentity(
  identity: RemoteSourceIdentity,
  expectedSize?: number,
): RemoteSourceIdentity
export function normalizeSourceIdentity(
  identity: LocalFileSourceIdentity,
  expectedSize?: number,
): LocalFileSourceIdentity
export function normalizeSourceIdentity(
  identity: SessionSourceIdentity,
  expectedSize?: number,
): SessionSourceIdentity
export function normalizeSourceIdentity(
  identity: SourceIdentity,
  expectedSize?: number,
): SourceIdentity
export function normalizeSourceIdentity(
  identity: SourceIdentity,
  expectedSize?: number,
): SourceIdentity {
  if (!validSize(identity.size) || (expectedSize !== undefined && identity.size !== expectedSize)) {
    throw invalidInput('Source identity size is invalid')
  }
  if (identity.kind === 'content') {
    if (
      identity.algorithm !== 'sha256' ||
      !/^[0-9a-f]{64}$/u.test(identity.digest) ||
      identity.strength !== 'strong' ||
      identity.stability !== 'content-addressed'
    ) {
      throw invalidInput('Content source identity is invalid')
    }
    return Object.freeze({ ...identity })
  }
  if (identity.kind === 'remote') {
    let url: string
    try {
      url = new URL(identity.url).href
    } catch {
      throw invalidInput('Remote source identity URL is invalid')
    }
    const validator = identity.validator
    if (
      (validator !== undefined && !nonEmpty(validator.value)) ||
      (validator !== undefined &&
        validator.kind !== 'etag' &&
        validator.kind !== 'version-id' &&
        validator.kind !== 'last-modified')
    ) {
      throw invalidInput('Remote source identity validator is invalid')
    }
    const strong = validator?.kind === 'etag' || validator?.kind === 'version-id'
    if (
      identity.strength !== (strong ? 'strong' : 'weak') ||
      identity.stability !== (strong ? 'versioned' : 'best-effort')
    ) {
      throw invalidInput('Remote source identity overstates its validator strength')
    }
    return Object.freeze({
      kind: 'remote',
      strength: identity.strength,
      stability: identity.stability,
      url,
      size: identity.size,
      ...(validator === undefined
        ? {}
        : { validator: Object.freeze({ kind: validator.kind, value: validator.value }) }),
    })
  }
  if (identity.kind === 'local-file') {
    if (
      identity.strength !== 'weak' ||
      identity.stability !== 'metadata' ||
      !nonEmpty(identity.nameOrPath) ||
      !Number.isFinite(identity.lastModified) ||
      identity.lastModified < 0
    ) {
      throw invalidInput('Local file source identity is invalid')
    }
    return Object.freeze({ ...identity })
  }
  if (
    identity.kind !== 'session' ||
    identity.strength !== 'session' ||
    identity.stability !== 'instance' ||
    !nonEmpty(identity.id)
  ) {
    throw invalidInput('Session source identity is invalid')
  }
  return Object.freeze({ ...identity })
}

export const createSessionSourceIdentity = (size: number): SessionSourceIdentity =>
  normalizeSourceIdentity(createSourceSessionIdentity(size))

export const getImageSourceIdentity = async (source: ImageSource): Promise<SourceIdentity> => {
  return normalizeSourceIdentity(await inheritImageSourceIdentity(source), source.size)
}
