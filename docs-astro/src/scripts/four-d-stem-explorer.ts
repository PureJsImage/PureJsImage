import type {
  FourDStemEvidenceSnapshot,
  FourDStemRenderedView,
  FourDStemWorkerRequest,
  FourDStemWorkerRoi,
} from './four-d-stem-types.ts'
import {
  isCurrentFourDStemWorkerResponseSequence,
  isFourDStemWorkerResponse,
  localRing,
  merlinCredit,
  merlinDisk,
  merlinHdrBytes,
  merlinMibBytes,
  merlinRing,
  practiceRing,
} from './four-d-stem-types.ts'

type FourDStemRequestPayload = FourDStemWorkerRequest extends infer Request
  ? Request extends FourDStemWorkerRequest
    ? Omit<Request, 'version' | 'sequence'>
    : never
  : never

type ElementConstructor<ElementType extends Element> = { new (): ElementType }

const requiredElement = <ElementType extends Element>(
  id: string,
  Constructor: ElementConstructor<ElementType>,
): ElementType => {
  const value = document.getElementById(id)
  if (!(value instanceof Constructor)) throw new Error(`4D-STEM element #${id} is missing`)
  return value
}

const formatBytes = (bytes: number): string =>
  bytes < 1_024
    ? `${bytes} B`
    : bytes < 1_048_576
      ? `${(bytes / 1_024).toFixed(1)} KiB`
      : `${(bytes / 1_048_576).toFixed(2)} MiB`

const merlinLicense = 'https://creativecommons.org/licenses/by/4.0/'

const draw = (canvas: HTMLCanvasElement, view: FourDStemRenderedView): void => {
  canvas.width = view.width
  canvas.height = view.height
  const context = canvas.getContext('2d')
  if (context === null) throw new Error('Canvas 2D context is unavailable')
  context.putImageData(new ImageData(view.pixels, view.width, view.height), 0, 0)
}

function outlineDetector(svg: SVGSVGElement, roi: FourDStemWorkerRoi) {
  svg.replaceChildren()
  if (roi.kind === 'rectangle' || roi.kind === 'point') {
    const rect = document.createElementNS(svg.namespaceURI, 'rect')
    rect.setAttribute('x', String(roi.x))
    rect.setAttribute('y', String(roi.y))
    rect.setAttribute('width', String(roi.kind === 'point' ? 1 : roi.width))
    rect.setAttribute('height', String(roi.kind === 'point' ? 1 : roi.height))
    svg.append(rect)
    return
  }
  const radii = roi.kind === 'circle' ? [roi.radius] : [roi.outerRadius, roi.innerRadius]
  for (const radius of radii) {
    if (radius === 0) continue
    const circle = document.createElementNS(svg.namespaceURI, 'circle')
    circle.setAttribute('cx', String(roi.x))
    circle.setAttribute('cy', String(roi.y))
    circle.setAttribute('r', String(radius))
    svg.append(circle)
  }
}

const canvasPoint = (canvas: HTMLCanvasElement, event: PointerEvent) => {
  const bounds = canvas.getBoundingClientRect()
  // Keep fractional motion through the last pixel. Only indices stop at size - 1.
  const x = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)) * canvas.width
  const y = Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)) * canvas.height
  return Object.freeze({
    x,
    y,
    column: Math.min(canvas.width - 1, Math.floor(x)),
    row: Math.min(canvas.height - 1, Math.floor(y)),
  })
}

type CanvasPoint = ReturnType<typeof canvasPoint>

const roiFromDrag = (kind: string, start: CanvasPoint, end: CanvasPoint): FourDStemWorkerRoi => {
  if (kind === 'point') {
    return Object.freeze({ kind: 'point', x: end.column, y: end.row })
  }
  if (kind === 'rectangle') {
    // Include the pixels under both ends of the drag.
    return Object.freeze({
      kind: 'rectangle',
      x: Math.min(start.column, end.column),
      y: Math.min(start.row, end.row),
      width: Math.abs(end.column - start.column) + 1,
      height: Math.abs(end.row - start.row) + 1,
    })
  }
  const radius = Math.max(0.75, Math.hypot(end.x - start.x, end.y - start.y))
  if (kind === 'annulus') {
    return Object.freeze({
      kind: 'annulus',
      x: start.x,
      y: start.y,
      innerRadius: radius * 0.55,
      outerRadius: radius,
    })
  }
  return Object.freeze({ kind: 'circle', x: start.x, y: start.y, radius })
}

export const startFourDStemExplorer = (): void => {
  const navigation = requiredElement('stem-navigation', HTMLCanvasElement)
  const diffraction = requiredElement('stem-diffraction', HTMLCanvasElement)
  const parallaxForm = requiredElement('stem-parallax-form', HTMLFormElement)
  const parallaxCanvas = requiredElement('stem-parallax-canvas', HTMLCanvasElement)
  const parallaxStatus = requiredElement('stem-parallax-status', HTMLElement)
  const parallaxRun = requiredElement('stem-parallax-run', HTMLButtonElement)
  const loadFixture = requiredElement('stem-load-fixture', HTMLButtonElement)
  const loadMerlin = requiredElement('stem-load-merlin', HTMLButtonElement)
  const merlinControls = requiredElement('stem-merlin', HTMLElement)
  const downloads = requiredElement('stem-downloads', HTMLElement)
  const crystalGuide = requiredElement('stem-crystal-guide', HTMLElement)
  const otherGuide = requiredElement('stem-other-guide', HTMLElement)
  const session = requiredElement('stem-session', HTMLElement)
  const ring = requiredElement('stem-ring', HTMLButtonElement)
  const disk = requiredElement('stem-disk', HTMLButtonElement)
  const views = requiredElement('stem-views', HTMLElement)
  const exportsBar = requiredElement('stem-exports', HTMLElement)
  const mapFrame = requiredElement('stem-map-frame', HTMLElement)
  const detectorFrame = requiredElement('stem-detector-frame', HTMLElement)
  const marker = requiredElement('stem-marker', HTMLElement)
  const outline = requiredElement('stem-outline', SVGSVGElement)
  const counts = requiredElement('stem-counts', HTMLOutputElement)
  const detectorSummary = requiredElement('stem-detector-summary', HTMLElement)
  const mibInput = requiredElement('stem-mib-file', HTMLInputElement)
  const hdrInput = requiredElement('stem-hdr-file', HTMLInputElement)
  const openMib = requiredElement('stem-open-mib', HTMLButtonElement)
  const detectorShape = requiredElement('stem-detector-shape', HTMLSelectElement)
  const scanShape = requiredElement('stem-scan-shape', HTMLSelectElement)
  const detectorReduction = requiredElement('stem-detector-reduction', HTMLSelectElement)
  const scanReduction = requiredElement('stem-scan-reduction', HTMLSelectElement)
  const detectorX = requiredElement('stem-detector-x', HTMLInputElement)
  const detectorY = requiredElement('stem-detector-y', HTMLInputElement)
  const detectorInner = requiredElement('stem-detector-inner', HTMLInputElement)
  const detectorOuter = requiredElement('stem-detector-outer', HTMLInputElement)
  const applyDetectorRoi = requiredElement('stem-apply-detector-roi', HTMLButtonElement)
  const downloadNavigation = requiredElement('stem-download-navigation', HTMLButtonElement)
  const downloadDiffraction = requiredElement('stem-download-diffraction', HTMLButtonElement)
  const exportEvidence = requiredElement('stem-export-evidence', HTMLButtonElement)
  const viewZoom = requiredElement('stem-view-zoom', HTMLInputElement)
  const fitViews = requiredElement('stem-fit-views', HTMLButtonElement)
  const closeDataset = requiredElement('stem-close', HTMLButtonElement)
  const status = requiredElement('stem-status', HTMLElement)
  const sourceSummary = requiredElement('stem-source-summary', HTMLElement)
  const cursorSummary = requiredElement('stem-cursor-summary', HTMLElement)
  const navigationRange = requiredElement('stem-navigation-range', HTMLElement)
  const diffractionRange = requiredElement('stem-diffraction-range', HTMLElement)
  const evidenceReads = requiredElement('stem-evidence-reads', HTMLElement)
  const evidenceTransfers = requiredElement('stem-evidence-transfers', HTMLElement)
  const evidenceCache = requiredElement('stem-evidence-cache', HTMLElement)
  const evidenceBlocks = requiredElement('stem-evidence-blocks', HTMLElement)
  const evidenceMemory = requiredElement('stem-evidence-memory', HTMLElement)
  const evidenceCancellations = requiredElement('stem-evidence-cancellations', HTMLElement)
  const evidenceCoverage = requiredElement('stem-evidence-coverage', HTMLElement)
  const evidenceTiles = requiredElement('stem-evidence-tiles', HTMLElement)
  const evidenceLatency = requiredElement('stem-evidence-latency', HTMLElement)
  const evidenceOperation = requiredElement('stem-evidence-operation', HTMLElement)
  const evidenceProvider = requiredElement('stem-evidence-provider', HTMLElement)
  const evidenceTimeline = requiredElement('stem-evidence-timeline', HTMLOListElement)
  const worker = new Worker(new URL('./four-d-stem-worker-entry.ts', import.meta.url), {
    type: 'module',
  })
  let sequence = 0
  let parallaxSequence: number | undefined
  let scanSize: readonly [number, number] = Object.freeze([1, 1])
  let cursor: readonly [number, number] = Object.freeze([0, 0])
  let requestedCursor = cursor
  let latestEvidence: FourDStemEvidenceSnapshot | undefined
  let source: 'merlin' | 'practice' | 'local' = 'merlin'
  let map: Float64Array | undefined
  let applied: { roi: FourDStemWorkerRoi; reduction: 'sum' | 'mean' } | undefined
  let pending: Extract<FourDStemRequestPayload, { type: 'detector-roi' | 'scan-roi' }> | undefined
  let scanRegion: Extract<FourDStemRequestPayload, { type: 'scan-roi' }> | undefined
  let viewScale = 1
  let viewOffsetX = 0
  let viewOffsetY = 0
  let drag:
    | {
        readonly target: 'navigation' | 'diffraction'
        readonly start: CanvasPoint
      }
    | undefined

  const nextSequence = (): number => {
    sequence += 1
    return sequence
  }

  const showPosition = () => {
    const [x, y] = cursor
    const [width, height] = scanSize
    cursorSummary.textContent =
      source === 'merlin'
        ? `Scan (${x}, ${y}) · original (${x + 35}, ${y + 76})`
        : `Scan ${x + 1}, ${y + 1} (1-based)`
    marker.hidden = false
    marker.style.left = `${(100 * x) / width}%`
    marker.style.top = `${(100 * y) / height}%`
    marker.style.width = `${100 / width}%`
    marker.style.height = `${100 / height}%`
    const current = map?.[y * width + x]
    const reference = map?.[0]
    const label = applied?.reduction === 'mean' ? 'mean counts' : 'counts'
    counts.value = current === undefined ? '' : `${current.toLocaleString()} ${label}`
    if (source === 'merlin' && reference !== undefined) {
      counts.value += `\nTop left · ${reference.toLocaleString()}`
    }
  }

  function setRing(roi: Extract<FourDStemWorkerRoi, { kind: 'annulus' }>) {
    detectorShape.value = 'annulus'
    detectorReduction.value = 'sum'
    detectorX.value = String(roi.x)
    detectorY.value = String(roi.y)
    detectorInner.value = String(roi.innerRadius)
    detectorOuter.value = String(roi.outerRadius)
  }

  const showMap = (view: FourDStemRenderedView) => {
    draw(navigation, view)
    map = view.values
    navigationRange.textContent = rangeText(view)
    showPosition()
    ring.setAttribute('aria-pressed', String(applied?.roi === merlinRing))
    disk.setAttribute('aria-pressed', String(applied?.roi === merlinDisk))
    if (applied) outlineDetector(outline, applied.roi)
  }

  const send = (request: FourDStemRequestPayload): void => {
    const opening =
      request.type === 'open-merlin' ||
      request.type === 'open-fixture' ||
      request.type === 'open-mib'
    if (views.inert && !opening && request.type !== 'close') return
    const message = { version: 1 as const, sequence: nextSequence(), ...request }
    requestedCursor = request.type === 'cursor' ? [request.scanX, request.scanY] : cursor
    pending = request.type === 'detector-roi' || request.type === 'scan-roi' ? request : undefined
    if (parallaxSequence !== undefined && request.type !== 'parallax') {
      parallaxStatus.textContent = 'The preview was superseded. Run it again when ready.'
    }
    parallaxSequence = request.type === 'parallax' ? message.sequence : undefined
    if (opening || request.type === 'close') {
      views.inert = true
      exportsBar.inert = true
      latestEvidence = undefined
      applied = undefined
      scanRegion = undefined
      map = undefined
      drag = undefined
      marker.hidden = true
      outline.replaceChildren()
      counts.value = ''
      cursorSummary.textContent = 'Scan'
      detectorSummary.textContent = 'Native counts'
      sourceSummary.textContent = ''
      navigationRange.textContent = diffractionRange.textContent = '—'
      for (const canvas of [navigation, diffraction]) {
        canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height)
      }
      merlinControls.hidden = true
      session.hidden = true
      downloads.hidden = true
      closeDataset.textContent = 'Cancel'
      closeDataset.disabled = false
      parallaxForm.reset()
      parallaxRun.disabled = true
      parallaxCanvas.hidden = true
      parallaxStatus.textContent = 'Enter the scan calibration to preview.'
      if (opening) {
        source =
          request.type === 'open-merlin'
            ? 'merlin'
            : request.type === 'open-fixture'
              ? 'practice'
              : 'local'
        const url = new URL(location.href)
        if (source === 'local') url.searchParams.delete('sample')
        else if (source === 'practice' || url.searchParams.has('sample'))
          url.searchParams.set('sample', source)
        if (url.href !== location.href) history.replaceState(history.state, '', url)
        loadMerlin.setAttribute('aria-pressed', String(source === 'merlin'))
        loadFixture.setAttribute('aria-pressed', String(source === 'practice'))
        crystalGuide.hidden = source !== 'merlin'
        otherGuide.hidden = source === 'merlin'
        otherGuide.textContent =
          source === 'practice'
            ? 'This synthetic 7 × 5 scan uses a 17 × 15 detector. Move the cursor to follow the bright disks or try the parallax controls.'
            : 'Your files stay in this tab. Choose a region on the detector to recalculate the map.'
      }
    }
    status.textContent =
      request.type === 'open-merlin'
        ? 'Opening the SrTiO₃ scan (1.58 MB)…'
        : 'Working locally in the dedicated worker…'
    worker.postMessage(message)
  }

  const evidence = (value: FourDStemEvidenceSnapshot): void => {
    latestEvidence = value
    evidenceCoverage.textContent = `${formatBytes(value.uniquePrimarySourceBytes)} unique MIB bytes of ${formatBytes(value.sourceBytes)} · ${value.logicalRanges.length} ranges · ${value.abortedReads} aborted reads`
    evidenceReads.textContent = `${value.logicalReads.toLocaleString()} reads · ${formatBytes(value.logicalBytes)}`
    evidenceTransfers.textContent =
      source === 'merlin'
        ? `Two demo files · ${formatBytes(merlinMibBytes + merlinHdrBytes)} before browser caching`
        : value.physicalTransfers === 0
          ? 'Local source · no network transfer'
          : `${value.physicalTransfers.toLocaleString()} requests · ${formatBytes(value.transferredBytes)}`
    evidenceCache.textContent = `${value.cacheHits.toLocaleString()} hits · ${value.cacheMisses.toLocaleString()} misses · ${value.coalescedConsumers.toLocaleString()} joined · ${value.cacheEvictions.toLocaleString()} evicted · ${formatBytes(value.retainedCacheBytes)} retained`
    evidenceBlocks.textContent = value.decodedBlocks.toLocaleString()
    evidenceMemory.textContent = `${formatBytes(value.liveManagedBytes)} live · ${formatBytes(value.peakManagedBytes)} peak`
    evidenceCancellations.textContent = value.cancellations.toLocaleString()
    evidenceTiles.textContent = `${value.decodedBlocks.toLocaleString()} decoded blocks · ${value.cacheAdmissions.toLocaleString()} cache admissions · ${formatBytes(value.sourceRetainedBytes)} source retained · ${formatBytes(value.derivedRetainedBytes)} derived retained`
    evidenceLatency.textContent =
      value.firstTileMilliseconds === null
        ? 'Not observed'
        : `${value.firstTileMilliseconds.toFixed(1)} ms`
    evidenceOperation.textContent = value.activeOperation
    evidenceProvider.textContent = value.provider
    evidenceTimeline.replaceChildren(
      ...value.timeline.map((entry) => {
        const item = document.createElement('li')
        item.textContent = `${(entry.timeMicroseconds / 1_000).toFixed(1)} ms · ${entry.type} · ${entry.label}`
        return item
      }),
    )
  }

  const rangeText = (view: FourDStemRenderedView): string =>
    `${view.range[0].toLocaleString(undefined, { maximumSignificantDigits: 6 })} to ${view.range[1].toLocaleString(undefined, { maximumSignificantDigits: 6 })}`

  worker.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (!isFourDStemWorkerResponse(event.data)) {
      status.textContent = 'The worker returned an invalid response. Reload the application.'
      return
    }
    const response = event.data
    if (!isCurrentFourDStemWorkerResponseSequence(response.sequence, sequence)) return
    if (response.type === 'error') {
      requestedCursor = cursor
      if (response.sequence === parallaxSequence) {
        parallaxStatus.textContent = response.message
        parallaxSequence = undefined
      }
      status.textContent =
        views.inert && source === 'merlin'
          ? `${response.message} Select the crystal again to retry or choose Practice data.`
          : response.message
      return
    }
    if (response.type === 'closed') {
      sourceSummary.textContent =
        'Dataset closed. Worker resources and retained tiles were released.'
      status.textContent = 'Closed. Choose a sample or a local MIB to continue.'
      closeDataset.disabled = true
      return
    }
    if (response.type === 'opened') {
      views.inert = false
      exportsBar.inert = false
      closeDataset.textContent = 'Close dataset'
      merlinControls.hidden = source !== 'merlin'
      session.hidden = false
      downloads.hidden = source !== 'merlin'
      scanShape.value = 'rectangle'
      scanReduction.value = 'mean'
      fitViews.click()
      parallaxRun.disabled = false
      scanSize = response.scanShape
      cursor = response.cursor
      requestedCursor = cursor
      const [width, height] = response.detectorShape
      const roi =
        source === 'merlin'
          ? merlinRing
          : source === 'practice'
            ? practiceRing
            : localRing(width, height)
      setRing(roi)
      applied = { roi, reduction: 'sum' }
      outline.setAttribute('viewBox', `0 0 ${width} ${height}`)
      showMap(response.navigation)
      draw(diffraction, response.diffraction)
      sourceSummary.textContent = `${response.name} · ${response.reader} · ${response.sampleType} · scan ${response.scanShape[0]} × ${response.scanShape[1]} (${response.roles.navigationX}, ${response.roles.navigationY}) · detector ${response.detectorShape[0]} × ${response.detectorShape[1]} (${response.roles.detectorX}, ${response.roles.detectorY})`
      diffractionRange.textContent = rangeText(response.diffraction)
      evidence(response.evidence)
      status.textContent =
        'Ready. Drag on either view or click the navigation map to move the scan cursor.'
      return
    }
    if (response.type === 'parallax') {
      parallaxSequence = undefined
      draw(parallaxCanvas, response.view)
      parallaxCanvas.hidden = false
      const { x, y, width, height } = response.region
      parallaxStatus.textContent = `Scan region (${x + 1}, ${y + 1}), ${width} × ${height} positions · ${response.elapsedMs.toFixed(1)} ms in the worker.`
      status.textContent = 'Ready. The parallax preview used bounded detector reads.'
      evidence(response.evidence)
      return
    }
    if (response.type === 'rendered') {
      if (response.target === 'navigation') {
        if (pending?.type !== 'detector-roi') return
        applied = pending
        if (applied?.roi === merlinRing || applied?.roi === merlinDisk) setRing(applied.roi)
        showMap(response.view)
      } else {
        draw(diffraction, response.view)
        diffractionRange.textContent = rangeText(response.view)
        scanRegion = pending?.type === 'scan-roi' ? pending : undefined
        detectorSummary.textContent = scanRegion
          ? `Scan region · ${scanRegion.reduction}`
          : 'Native counts'
      }
      if (response.cursor !== undefined) {
        cursor = response.cursor
        showPosition()
      }
      evidence(response.evidence)
      status.textContent = 'Ready. The displayed result came from bounded worker reads and tiles.'
      return
    }
    if (response.type === 'evidence') evidence(response.evidence)
  })

  worker.addEventListener('error', () => {
    status.textContent = 'The worker stopped. Reload the page to restart it safely.'
  })

  parallaxForm.addEventListener('submit', (event) => {
    event.preventDefault()
    parallaxCanvas.hidden = true
    parallaxStatus.textContent = 'Reading the scan region…'
    const read = (field: string): number =>
      requiredElement(`stem-parallax-${field}`, HTMLInputElement).valueAsNumber
    const upsample = requiredElement('stem-parallax-upsample', HTMLSelectElement).value
    send({
      type: 'parallax',
      geometry: {
        scanStepNm: read('step'),
        detectorStepPerNm: read('detector-step'),
        wavelengthNm: read('wavelength'),
        defocusNm: read('defocus'),
        centerX: read('x'),
        centerY: read('y'),
        radiusPixels: read('radius'),
        upsample: upsample === '4' ? 4 : upsample === '2' ? 2 : 1,
      },
    })
  })

  loadFixture.addEventListener('click', () => send({ type: 'open-fixture' }))
  loadMerlin.addEventListener('click', () => send({ type: 'open-merlin' }))
  for (const [button, roi] of [
    [ring, merlinRing],
    [disk, merlinDisk],
  ] as const) {
    button.addEventListener('click', () => {
      send({ type: 'detector-roi', roi, reduction: 'sum' })
    })
  }
  openMib.addEventListener('click', () => {
    const mib = mibInput.files?.[0]
    if (mib === undefined) {
      status.textContent = 'Choose a processed .mib file first.'
      return
    }
    const hdr = hdrInput.files?.[0]
    send({ type: 'open-mib', mib, ...(hdr === undefined ? {} : { hdr }) })
  })
  mibInput.addEventListener('change', () => {
    openMib.disabled = mibInput.files?.[0] === undefined
  })

  const numberValue = (input: HTMLInputElement): number => Number(input.value)
  applyDetectorRoi.addEventListener('click', () => {
    const x = numberValue(detectorX)
    const y = numberValue(detectorY)
    const innerRadius = numberValue(detectorInner)
    const outerRadius = numberValue(detectorOuter)
    const kind = detectorShape.value
    const roi: FourDStemWorkerRoi =
      kind === 'point'
        ? { kind: 'point', x: Math.floor(x), y: Math.floor(y) }
        : kind === 'rectangle'
          ? {
              kind: 'rectangle',
              x: x - outerRadius,
              y: y - outerRadius,
              width: outerRadius * 2,
              height: outerRadius * 2,
            }
          : kind === 'circle'
            ? { kind: 'circle', x, y, radius: outerRadius }
            : { kind: 'annulus', x, y, innerRadius, outerRadius }
    send({
      type: 'detector-roi',
      roi,
      reduction: detectorReduction.value === 'mean' ? 'mean' : 'sum',
    })
  })

  const downloadCanvas = (canvas: HTMLCanvasElement, name: string): void => {
    let output = canvas
    if (source === 'merlin') {
      // Keep credit legible even on a 12 × 12 map. The image itself uses nearest neighbors.
      output = document.createElement('canvas')
      output.width = 768
      output.height = 824
      const ctx = output.getContext('2d')
      if (!ctx) throw new Error('Canvas 2D context is unavailable')
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(canvas, 0, 0, 768, 768)
      ctx.fillStyle = '#101827'
      ctx.fillRect(0, 768, 768, 56)
      ctx.fillStyle = '#ffffff'
      ctx.font = '15px sans-serif'
      ctx.fillText(merlinCredit, 12, 790, 744)
      ctx.fillText(merlinLicense, 12, 812, 744)
    }
    output.toBlob((blob) => {
      if (blob === null) {
        status.textContent = 'The browser could not encode this canvas as PNG.'
        return
      }
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
      URL.revokeObjectURL(url)
    }, 'image/png')
  }
  downloadNavigation.addEventListener('click', () =>
    downloadCanvas(navigation, 'purejsimage-4d-stem-navigation.png'),
  )
  downloadDiffraction.addEventListener('click', () =>
    downloadCanvas(diffraction, 'purejsimage-4d-stem-diffraction.png'),
  )
  exportEvidence.addEventListener('click', () => {
    if (latestEvidence === undefined) return
    const record =
      source === 'merlin'
        ? {
            ...latestEvidence,
            credit: merlinCredit,
            license: merlinLicense,
            demoBytes: merlinMibBytes + merlinHdrBytes,
            crop: { x: 35, y: 76, width: 12, height: 12 },
            cursor,
            detector: applied && { roi: applied.roi, reduction: applied.reduction },
            scanRegion: scanRegion && { roi: scanRegion.roi, reduction: scanRegion.reduction },
            value: map?.[cursor[1] * scanSize[0] + cursor[0]],
          }
        : latestEvidence
    const blob = new Blob([`${JSON.stringify(record, null, 2)}\n`], {
      type: 'application/json',
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'purejsimage-4d-stem-evidence.json'
    link.click()
    URL.revokeObjectURL(url)
  })

  const applyViewScale = (): void => {
    for (const canvas of [mapFrame, detectorFrame]) {
      canvas.style.transform = `translate(${viewOffsetX}px, ${viewOffsetY}px) scale(${viewScale})`
      canvas.style.transformOrigin = 'center'
    }
  }
  for (const canvas of [navigation, diffraction]) {
    canvas.addEventListener('wheel', (event) => {
      event.preventDefault()
      viewScale = Math.max(0.5, Math.min(8, viewScale * (event.deltaY < 0 ? 1.15 : 1 / 1.15)))
      viewZoom.value = String(viewScale)
      applyViewScale()
    })
  }
  viewZoom.addEventListener('input', () => {
    viewScale = numberValue(viewZoom)
    applyViewScale()
  })
  fitViews.addEventListener('click', () => {
    viewScale = 1
    viewOffsetX = 0
    viewOffsetY = 0
    viewZoom.value = '1'
    applyViewScale()
  })
  closeDataset.addEventListener('click', () => send({ type: 'close' }))

  const pointerDown =
    (target: 'navigation' | 'diffraction', canvas: HTMLCanvasElement) =>
    (event: PointerEvent): void => {
      canvas.setPointerCapture(event.pointerId)
      drag = Object.freeze({ target, start: canvasPoint(canvas, event) })
    }
  const pointerUp =
    (target: 'navigation' | 'diffraction', canvas: HTMLCanvasElement) =>
    (event: PointerEvent): void => {
      if (drag?.target !== target) return
      const end = canvasPoint(canvas, event)
      const start = drag.start
      drag = undefined
      const kind = target === 'navigation' ? scanShape.value : detectorShape.value
      const roi = roiFromDrag(kind, start, end)
      if (
        target === 'navigation' &&
        Math.hypot(end.x - start.x, end.y - start.y) < 0.75 &&
        (roi.kind !== 'rectangle' || (roi.width === 1 && roi.height === 1))
      ) {
        send({ type: 'cursor', scanX: end.column, scanY: end.row })
        return
      }
      if (target === 'navigation') {
        if (roi.kind === 'annulus') return
        send({
          type: 'scan-roi',
          roi,
          reduction: scanReduction.value === 'sum' ? 'sum' : 'mean',
        })
      } else {
        send({
          type: 'detector-roi',
          roi,
          reduction: detectorReduction.value === 'mean' ? 'mean' : 'sum',
        })
      }
    }
  navigation.addEventListener('pointerdown', pointerDown('navigation', navigation))
  navigation.addEventListener('pointerup', pointerUp('navigation', navigation))
  diffraction.addEventListener('pointerdown', pointerDown('diffraction', diffraction))
  diffraction.addEventListener('pointerup', pointerUp('diffraction', diffraction))
  for (const canvas of [navigation, diffraction]) {
    canvas.addEventListener('pointercancel', () => {
      drag = undefined
    })
  }

  navigation.addEventListener('keydown', (event) => {
    if (event.shiftKey) {
      if (event.key === 'ArrowLeft') viewOffsetX -= 12
      else if (event.key === 'ArrowRight') viewOffsetX += 12
      else if (event.key === 'ArrowUp') viewOffsetY -= 12
      else if (event.key === 'ArrowDown') viewOffsetY += 12
      else return
      event.preventDefault()
      applyViewScale()
      return
    }
    let [x, y] = requestedCursor
    if (event.key === 'ArrowLeft') x -= 1
    else if (event.key === 'ArrowRight') x += 1
    else if (event.key === 'ArrowUp') y -= 1
    else if (event.key === 'ArrowDown') y += 1
    else return
    event.preventDefault()
    send({
      type: 'cursor',
      scanX: Math.max(0, Math.min(scanSize[0] - 1, x)),
      scanY: Math.max(0, Math.min(scanSize[1] - 1, y)),
    })
  })

  window.addEventListener('beforeunload', () => {
    worker.postMessage({ version: 1, type: 'close', sequence: nextSequence() })
    worker.terminate()
  })

  const practice = new URL(location.href).searchParams.get('sample') === 'practice'
  send(practice ? { type: 'open-fixture' } : { type: 'open-merlin' })
}
