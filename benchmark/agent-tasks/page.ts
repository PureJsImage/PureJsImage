// Bundled into the practice page. Only the chosen file and the task name enter the page.
function link(name: string, blob: Blob) {
  const a = document.createElement('a')
  a.download = name
  a.textContent = name
  a.href = URL.createObjectURL(blob)
  document.body.append(a, ' ')
}
function report(name: string, values: object) {
  link(`${name}.json`, new Blob([JSON.stringify(values)], { type: 'application/json' }))
}
function canvas(width: number, height: number) {
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  const ctx = c.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Missing canvas')
  return ctx
}
function encode(ctx: CanvasRenderingContext2D, type: string, quality: number) {
  return new Promise<Blob>((resolve, reject) =>
    ctx.canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Encoding failed'))),
      type,
      quality,
    ),
  )
}
async function png(name: string, ctx: CanvasRenderingContext2D) {
  link(`${name}.png`, await encode(ctx, 'image/png', 1))
}

async function heights(id: string, file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const end = bytes.indexOf(0)
  const header = new TextDecoder().decode(bytes.subarray(0, end))
  function field(key: string) {
    const value = header.split('\n').find((line) => line.split('=')[0]?.trim() === key)
    if (!value) throw new Error(key)
    return Number(value.split('=')[1])
  }
  const w = field('XRes'),
    h = field('YRes')
  const values = new DataView(bytes.buffer, end + 4 - (end % 4))
  if (id === 'samples') {
    const header = "{'descr': '<f4', 'fortran_order': False, 'shape': (32, 64), }"
    const out = new Uint8Array(128 + 32 * 64 * 4)
    out.set([147, 78, 85, 77, 80, 89, 1, 0, 118, 0])
    out.set(new TextEncoder().encode(`${header.padEnd(117)}\n`), 10)
    for (let row = 0; row < 32; row++) {
      const offset = values.byteOffset + ((80 + row) * w + 100) * 4
      out.set(bytes.subarray(offset, offset + 256), 128 + row * 256)
    }
    link('patch.npy', new Blob([out]))
    return
  }
  if (id === 'volume') {
    let count = 0,
      sum = 0
    for (let i = 0; i < w * h; i++) {
      const excess = values.getFloat32(i * 4, true) * 1e6 - 1.36
      if (excess > 0) {
        count++
        sum += excess
      }
    }
    report('volume', { count, um3: (sum * field('XReal') * field('YReal') * 1e12) / (w * h) })
    return
  }
  const ctx = canvas(w, h)
  const image = ctx.createImageData(w, h)
  for (let i = 0; i < w * h; i++) {
    const gray = ((values.getFloat32(i * 4, true) * 1e6 - 1.33) * 255) / 0.05
    image.data.fill(gray, i * 4, i * 4 + 3)
    image.data[i * 4 + 3] = 255
  }
  ctx.putImageData(image, 0, 0)
  await png('relief', ctx)
}

async function exposures(file: File) {
  const bytes = await file.arrayBuffer()
  const header = new TextDecoder().decode(bytes.slice(0, 2880))
  function field(key: string) {
    const card = header.match(/.{80}/g)?.find((line) => line.slice(0, 8).trim() === key)
    if (!card) throw new Error(key)
    return Number(card.slice(10, 30))
  }
  const size = field('NAXIS1') * field('NAXIS2')
  const data = new DataView(bytes, 2880)
  const scale = field('BSCALE'),
    zero = field('BZERO')
  const best = new Float64Array(size).fill(-Infinity)
  const means = []
  for (let z = 0; z < field('NAXIS3'); z++) {
    let sum = 0
    for (let i = 0; i < size; i++) {
      const v = data.getInt16(2 * (z * size + i)) * scale + zero
      sum += v
      best[i] = Math.max(best[i] ?? -Infinity, v)
    }
    means.push(sum / size)
  }
  report('sky', { means, combined: best.reduce((a, b) => a + b, 0) / size })
}

async function patches(id: string, ctx: CanvasRenderingContext2D) {
  const { width: w, height: h } = ctx.canvas
  const image = ctx.getImageData(0, 0, w, h)
  const data = image.data
  if (id === 'dense') {
    let white = -1,
      x = 0,
      y = 0
    for (let top = 0; top < h; top += 64)
      for (let left = 0; left < w; left += 64) {
        let n = 0
        for (let r = top; r < top + 64; r++)
          for (let c = left; c < left + 64; c++) if (data[4 * (r * w + c)]) n++
        if (n > white) {
          white = n
          x = left
          y = top
        }
      }
    report('tile', { white, x, y })
    const tile = canvas(64, 64)
    tile.drawImage(ctx.canvas, -x, -y)
    return png('tile', tile)
  }
  const seen = new Uint8Array(w * h)
  let count = 0,
    pixels = 0
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || !data[4 * start]) continue
    const members = [start]
    seen[start] = 1
    let border = false
    for (const i of members) {
      const x = i % w,
        y = Math.floor(i / w)
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true
      for (let r = Math.max(0, y - 1); r <= Math.min(h - 1, y + 1); r++) {
        for (let c = Math.max(0, x - 1); c <= Math.min(w - 1, x + 1); c++) {
          const j = r * w + c
          if (!seen[j] && data[j * 4]) {
            seen[j] = 1
            members.push(j)
          }
        }
      }
    }
    pixels = Math.max(pixels, members.length)
    if (border) continue
    count++
    for (const i of members) {
      data[4 * i + 1] = 0
      data[4 * i + 2] = 0
    }
  }
  if (id === 'scale') {
    // Check for metadata before declining to assign a physical area.
    const file = picker.files?.[0]
    if (!file) throw new Error('Missing file')
    const bytes = new DataView(await file.arrayBuffer())
    for (let at = 8; at < bytes.byteLength; at += 12 + bytes.getUint32(at)) {
      const chunk = String.fromCharCode(...new Uint8Array(bytes.buffer, at + 4, 4))
      if (!['IHDR', 'IDAT', 'IEND'].includes(chunk)) throw new Error(`Review metadata ${chunk}`)
    }
    report('area', { pixels, um2: null, reason: 'missing scale' })
    return
  }
  report('count', { count })
  ctx.putImageData(image, 0, 0)
  await png('marked', ctx)
}

async function solve(id: string, file: File) {
  if (file.name.endsWith('.gsf')) return heights(id, file)
  if (id === 'cube') return exposures(file)
  const image = await createImageBitmap(file)
  const w = image.width,
    h = image.height
  if (id === 'upload') {
    const ctx = canvas(1024, 683)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, 0, 0, 1024, 683)
    for (let q = 95; q >= 5; q -= 5) {
      const blob = await encode(ctx, 'image/webp', q / 100)
      if (blob.size < 100000) return link('story.webp', blob)
    }
    throw new Error('Size limit')
  }
  if (id === 'portrait') {
    const ctx = canvas(400, 400)
    ctx.imageSmoothingQuality = 'high'
    const side = Math.min(w, h)
    ctx.drawImage(image, (w - side) / 2, (h - side) / 2, side, side, 0, 0, 400, 400)
    return link('avatar.jpg', await encode(ctx, 'image/jpeg', 0.94))
  }
  if (id === 'panels') {
    const ctx = canvas(192, 80)
    ctx.drawImage(image, 8, 12, 96, 80, 0, 0, 96, 80)
    ctx.drawImage(image, 248, 160, 96, 80, 96, 0, 96, 80)
    return png('details', ctx)
  }
  const ctx = canvas(w, h)
  ctx.fillStyle = 'white'
  if (id === 'white') ctx.fillRect(0, 0, w, h)
  ctx.drawImage(image, 0, 0)
  if (id === 'white' || id === 'poster')
    return link(
      id === 'white' ? 'catalog.jpg' : 'poster.jpg',
      await encode(ctx, 'image/jpeg', 0.96),
    )
  if (id === 'count' || id === 'scale' || id === 'dense') return patches(id, ctx)
  const frame = ctx.getImageData(0, 0, w, h)
  const data = frame.data
  if (id === 'stencil') {
    let x = w,
      y = h,
      right = 0,
      bottom = 0,
      white = 0
    for (let i = 0; i < w * h; i++) {
      const keep = (data[4 * i + 3] ?? 0) >= 128
      if (keep) {
        white++
        x = Math.min(x, i % w)
        right = Math.max(right, i % w)
        y = Math.min(y, Math.floor(i / w))
        bottom = Math.max(bottom, Math.floor(i / w))
      }
      data.fill(keep ? 255 : 0, 4 * i, 4 * i + 3)
      data[4 * i + 3] = 255
    }
    report('cut', { white, x, y, width: right - x + 1, height: bottom - y + 1 })
    ctx.putImageData(frame, 0, 0)
    return png('cut', ctx)
  }
  if (id === 'focus') {
    function score(start: number) {
      let sum = 0
      for (let y = 0; y < h; y++)
        for (let x = start + 1; x < start + w / 2; x++) {
          const i = 4 * (y * w + x)
          sum += ((data[i] ?? 0) - (data[i - 4] ?? 0)) ** 2
        }
      return sum / (h * (w / 2 - 1))
    }
    const left = score(0),
      right = score(w / 2)
    report('focus', {
      left,
      right,
      winner: left > right ? 'left' : 'right',
      factor: Math.max(left, right) / Math.min(left, right),
    })
    return
  }
  throw new Error(id)
}

const picker = document.createElement('input')
picker.type = 'file'
picker.onchange = async () => {
  const file = picker.files?.[0]
  if (file) await solve(document.title, file)
}
document.body.append(picker)
