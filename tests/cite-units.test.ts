import { describe, expect, it } from 'vitest'
import { isQualified } from '../src/cite/number-context.ts'
import { stepsBetween, unitOf } from '../src/cite/units.ts'

const read = (heading: string, titles: string[] = [], inline?: string) =>
  unitOf('45', inline, { headings: [heading], titles })

describe('the unit of a number', () => {
  it.each([
    ['Limit (dBuV/m)', 'dBuV/m'],
    ['Field strength (dBµV/m) at 3 m', 'dBµV/m'],
    ['PSD (dBm in 100 kHz)', 'dBm'],
    ['Power in 1 MHz (dBm)', 'dBm'],
    ['Conc. (mg/L)', 'mg/L'],
    ['Flow (L/min)', 'L/min'],
    ['Level (in dBm)', 'dBm'],
    ['Power / W', 'W'],
    ['Voltage (V, peak)', 'V'],
    ['Peak/Average (dBm)', 'dBm'],
    ['AC/DC voltage (V)', 'V'],
    ['Size 3 × 4 (mm)', 'mm'],
    ['Power per channel (W)', 'W'],
  ])('comes from %s', (heading, unit) => {
    expect(read(heading)).toEqual({ unit })
  })

  it.each([
    'Level (3 m distance)',
    'Power (10 min average)',
    'Bandwidth (6 dB)',
    'Mode (A or B)',
    'Phases A, B, C',
    'Vitamin A',
    'Voltage V',
    'N/A',
    'Discharge 3 (ft /s)',
  ])('is not in %s', (heading) => {
    expect(read(heading)).toEqual({})
  })

  it.each([
    'Current (A) x 10',
    'Cost (×1000 USD)',
    'Values in 1000 USD',
    'Power (100 mW)',
    'Count (10³)',
    'Power (W)/m²',
    'Power (W) per hour',
    'Dose/kg (mg)',
    'Freq (MHz) / Level (dBm)',
  ])('is not clear from %s', (heading) => {
    expect(read(heading).why).toContain(heading)
  })

  it('compares the lines above a table only with the same kind of unit', () => {
    expect(read('Power (W)', ['Units: mW']).why).toContain('disagree')
    expect(read('Power (W)', ['Readings in 0.1 W.']).why).toContain('0.1 W')
    expect(read('Current (A)', ['Table 3. Output power (W)'])).toEqual({ unit: 'A' })
    expect(read('Channel', ['Table 3. Output power (W)'])).toEqual({})
    expect(read('Voltage V', [], 'mV').why).toContain('disagree')
  })

  it('compares a unit column only with the same kind of unit', () => {
    const beside = (heading: string, column: string) =>
      unitOf('45', undefined, { headings: [heading], titles: [], column })
    expect(beside('Power (mW)', 'W').why).toContain('unit column')
    expect(beside('Frequency (MHz)', 'dBm')).toEqual({ unit: 'MHz' })
    expect(beside('Typ', 'V')).toEqual({})
  })

  it('converts rates with the same divisor', () => {
    expect(stepsBetween('dBuV/m', 'dBµV/m')).toBe(0)
    expect(stepsBetween('mV/m', 'V/m')).toBe(-3)
    expect(stepsBetween('mg/L', 'mg/kg')).toBeUndefined()
  })
})

it('knows words that change a number beside them', () => {
  for (const text of ['over 45', '45 to 50', '45 W/m²', '3 mm per side'])
    expect(isQualified(text)).toBe(true)
  for (const text of ['45 and/or 3', '45 N/A', '45 units']) expect(isQualified(text)).toBe(false)
})
