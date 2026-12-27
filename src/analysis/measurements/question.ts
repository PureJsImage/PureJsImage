import { invalidInput } from '../../errors.ts'
import type { ScientificAxisDescriptor } from '../../scientific/dataset.ts'
import { finiteNumber, recordValue } from '../../scientific/input-values.ts'
import { decimalCenter, spectralCenter } from '../../scientific/spectral-center.ts'
import {
  type MeasurementWindow,
  measurementKeys,
  type NdviRequest,
  type PeakRatioRequest,
  readRequest,
  window,
} from './request.ts'

type Peak = MeasurementWindow | { readonly nearest: number }
export type Question =
  | NdviRequest
  | (Omit<PeakRatioRequest, 'peakA' | 'peakB'> & {
      readonly peakA: Peak
      readonly peakB: Peak
    })

export function parseQuestion(value: unknown): Question {
  return readRequest(value, (input, label) => {
    const peak = recordValue(input, label)
    if (!Object.hasOwn(peak, 'nearest')) return window(peak, label)
    measurementKeys(peak, ['nearest'], label)
    return { nearest: finiteNumber(peak.nearest, label) }
  })
}

function nearest(axis: ScientificAxisDescriptor, target: number, label: string) {
  const c = axis.coordinates
  if (!axis.unit || (c.type !== 'lookup' && c.type !== 'linear') || axis.length > 1_000_000)
    throw invalidInput('Choose a calibrated spectral axis with at most 1,000,000 channels.')
  let low = Infinity
  let high = -Infinity
  let best = Infinity
  let selected = 0
  let tied = false
  const centerAt = spectralCenter(axis)
  const decimalAt = decimalCenter(axis)
  for (let i = 0; i < axis.length; i++) {
    const center = centerAt(i)
    if (!Number.isFinite(center)) throw invalidInput('Check the spectral calibration.')
    const decimal = decimalAt(i)
    low = Math.min(low, center, decimal)
    high = Math.max(high, center, decimal)
    const distance = Math.abs(decimal - target)
    if (distance < best) {
      selected = center
      best = distance
      tied = false
    } else if (distance === best) tied = true
  }
  if (target < low || target > high)
    throw invalidInput(
      `${label} is outside ${low} to ${high} ${axis.unit}. Choose a position inside this range or a different file.`,
    )
  if (tied)
    throw invalidInput(
      `Two channels are equally close to ${label}. Give an explicit window with from and to.`,
    )
  return { from: selected, to: selected }
}

/** Saved jobs always name the exact centers, so replay needs no rounding rule. */
export function resolveQuestion(value: Question, axes: readonly ScientificAxisDescriptor[]) {
  const q = parseQuestion(value)
  if (q.operation !== 'peak-ratio') return q
  const axis = axes.find((item) => item.id === q.spectralAxis)
  function resolve(peak: Peak, label: string) {
    if (!('nearest' in peak)) return peak
    if (!axis) throw invalidInput('Choose a spectral axis listed by inspect.')
    return nearest(axis, peak.nearest, label)
  }
  return Object.freeze({
    ...q,
    peakA: resolve(q.peakA, 'peakA'),
    peakB: resolve(q.peakB, 'peakB'),
  })
}
