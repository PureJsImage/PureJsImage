/** A NumPy file of one plane, so that measured values keep their type. */
export function npy(data: Uint16Array | Float32Array, width: number, height: number): Uint8Array {
  const type = data instanceof Uint16Array ? '<u2' : '<f4'
  const text = `{'descr': '${type}', 'fortran_order': False, 'shape': (${height}, ${width}), }`
  const length = Math.ceil((text.length + 11) / 64) * 64 - 10
  const head = Buffer.from(`\x93NUMPY\x01\0\0\0${text.padEnd(length - 1)}\n`, 'latin1')
  head.writeUInt16LE(length, 8)
  return Buffer.concat([head, Buffer.from(data.buffer, data.byteOffset, data.byteLength)])
}
