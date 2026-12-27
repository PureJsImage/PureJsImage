import { docsVersion } from './docs/catalog.ts'

const guides = [
  {
    href: '/scientific/measurements/',
    title: 'Scientific measurements and Sentinel-2 NDVI',
    description:
      'Inspect WDF, Bruker BCF, ENVI and Sentinel-2 data. Plan a measurement, check its read budget, save the result and repeat it in another process.',
    keywords: 'openMeasurement measurement jobs SAFE masks bands red NIR acquisition source',
  },
  {
    href: '/scientific/spectral-windows/',
    title: 'Measure spectral windows in JavaScript',
    description:
      'Choose inclusive channel bounds and calculate sums, means, integrals and corrected ratios on calibrated spectra. Compare ENVI BIP, BIL and BSQ reads.',
    keywords: 'prepareSpectralWindows ENVI wavelength WDF BCF background calibration peak mask',
  },
  {
    href: '/scientific/raman/',
    title: 'Raman ratio maps from WDF files',
    description:
      'Explore a Renishaw WDF map, inspect a spectrum and move four windows to compare corrected Raman peaks. Save a measurement for independent verification.',
    keywords: 'WiRE spectroscopy background counts shifts ROI peaks spectral windows',
  },
  {
    href: '/scientific/eds/',
    title: 'EDS maps and spectra from Bruker BCF files',
    description:
      'Inspect the Apollo 17 lunar soil image and its stored spectrum. Compare a pixel with the whole field on a complete practice BCF map.',
    keywords: 'EDX energy dispersive spectroscopy X-ray counts keV spectrum images alignment',
  },
  {
    href: '/scientific/registered/',
    title: 'Measure EDS counts on a microscope image',
    description:
      'Align two grids with landmarks, count detector pixels and see how the fit changes the spectrum. Try overlapping patches on a tiled image.',
    keywords:
      'registration registered-spectrum alignment EDS EDAX Bruker BCF ROI polygon landmark fit residuals masks sensitivity patches stitching',
  },
  {
    href: '/scientific/patches/',
    title: 'Predict on patches and stitch the result',
    description:
      'Reassemble fluorescence and manual labels from overlapping patches. Check a nucleus at a seam, count changed pixels and inspect the difference.',
    keywords:
      'planPatches readPatches predict tiled TIFF SVS stitching halo overlapping seam ownership HWC CHW whole slide',
  },
  {
    href: '/scientific/edax/',
    title: 'Read EDAX SPD counts and SPC spectra',
    description:
      'Compare two regions of an alloy across energy windows. Open an EDAX SPD map and SPC spectrum, or repeat the local Allende measurement.',
    keywords:
      'EDAX Genesis EDS EDX XRF SPD IPR detector bins companions spectrum energy microscopy keV',
  },
  {
    href: '/scientific/mla-xpoints/',
    title: 'Read MLA xpoints spectra and JKF links',
    description:
      'Read sparse FEI or Thermo MLA spectra by record. Check JKF frame, grain and particle IDs, repeated positions and missing channels.',
    keywords: 'MLA mineral liberation analysis xpoints JKF Kindisch EDS record offset counts grain',
  },
  {
    href: '/scientific/tofwerk/',
    title: 'Read Tofwerk fibTOF nominal peaks',
    description:
      'Inspect a SIMS depth profile at one pixel, select nominal masses and sum the stored peak intensities. See when the HDF5 cache avoids repeat reads.',
    keywords: 'Tofwerk fibTOF SIMS depth profile nominal mass Da sputter slice PeakData TofDAQ',
  },
  {
    href: '/scientific/hdf5/',
    title: 'HDF5 chunk cache for repeated reads',
    description:
      'Set a byte limit for decoded HDF5 chunks and see how cache size affects repeated reads. Compare decompression counts with bytes fetched.',
    keywords: 'hdf5ChunkCacheBytes HSpy EIGER Delmic LRU inflate compression reuse eviction',
  },
  {
    href: '/scientific/ome-zarr-writing/',
    title: 'OME-Zarr writer for calibrated stacks',
    description:
      'Convert a Leica LIF stack to OME-Zarr, inspect metadata changes, resume an interrupted export and compare channel samples at their physical positions.',
    keywords:
      'Leica dendrites NGFF 0.4 Zarr v2 CZYX channels microscopy conversion write export preflight',
  },
  {
    href: '/scientific/reproducibility/',
    title: 'Verify a measurement bundle',
    description:
      'Check saved files, repeat the calculation on embedded samples or compare a measurement with the original acquisition. Inspect mismatches and masks.',
    keywords: 'replay reproducibility integrity subset original provenance source NumPy Python',
  },
  {
    href: '/cli/',
    title: 'PureJsImage command line: PDF files, pictures and measurements',
    description:
      'Find a value in a PDF, make one table from many reports, compare two versions, and plan and verify a scientific measurement from a terminal with Node.js.',
    keywords:
      'CLI terminal shell npx npm pack inspect plan run verify bundle flags limits stderr JSON cite evidence compare text',
  },
  {
    href: '/scientific/benchmarks/',
    title: 'Scientific reader and measurement benchmarks',
    description:
      'Compare reader costs, WDF and BCF reductions, HDF5 chunk reuse and stack conversion. Check how time, memory, requests and bytes were measured.',
    keywords: 'performance instrument speed throughput memory RSS logical reads transfer',
  },
  {
    href: '/scientific/corpus/',
    title: 'Scientific measurement test corpus',
    description:
      'Find pinned inputs, rights, supported operations and independent checks for scientific measurements. See which cases passed and which could not run.',
    keywords: 'cases reference datasets fixtures evidence Python oracles limitations',
  },
]

export const measurementGuides = guides.map((guide) => ({
  ...guide,
  markdown: `${guide.href}index.md`,
  version: docsVersion,
}))

const readerGuides: Readonly<Record<string, string>> = {
  'purejsimage/wdf': '/scientific/raman/',
  'purejsimage/edax': '/scientific/edax/',
  'purejsimage/mla-xpoints': '/scientific/mla-xpoints/',
  'purejsimage/bcf': '/scientific/eds/',
  'purejsimage/envi': '/scientific/spectral-windows/',
  'purejsimage/hdf5': '/scientific/hdf5/',
  'purejsimage/hspy': '/scientific/hdf5/',
  'purejsimage/delmic': '/scientific/hdf5/',
  'purejsimage/tofwerk': '/scientific/tofwerk/',
  'purejsimage/eiger': '/scientific/hdf5/',
  'purejsimage/lif': '/scientific/ome-zarr-writing/',
  'purejsimage/ome-zarr': '/scientific/ome-zarr-writing/',
}

export function measurementGuideForReader(id: string) {
  return measurementGuides.find((guide) => guide.href === readerGuides[id])
}
