interface Task {
  topic: 'Photos' | 'Pixels' | 'Uploads' | 'Migration' | 'Science'
  title: string
  href: string
  keywords: string
}

export const imageTasks = (codecNames: readonly string[]): Task[] => [
  {
    topic: 'Photos',
    title: 'Resize a JPEG in Node.js',
    href: '/resize-image-nodejs/',
    keywords:
      'jpg thumbnail buffer file photo resize images withoutEnlargement make smaller nodejs javascript without native dependencies',
  },
  {
    topic: 'Uploads',
    title: 'Fit a JPEG under 100 KB or 500 KB',
    href: '/compress-image-before-upload/',
    keywords:
      'browser upload jpeg jpg target file size bytes reduce compress 100kb 500kb limit_exceeded images too large before uploading fit under shrink',
  },
  {
    topic: 'Uploads',
    title: 'Will this image job fit?',
    href: '/guides/image-memory/',
    keywords: 'memory limit upload resize convert maxManagedBytes sink retry lambda worker rss',
  },
  {
    topic: 'Pixels',
    title: 'Convert Canvas or RGBA to PNG',
    href: '/raw-pixels/',
    keywords: 'raw pixels bitmap imagedata uint8array fromraw toraw browser',
  },
  {
    topic: 'Photos',
    title: 'Crop around a focal point',
    href: '/resize-image-nodejs/#crop',
    keywords:
      'smart crop cover attention avatar resize fit inside contain outside fill focal point',
  },
  {
    topic: 'Uploads',
    title: 'Package a thumbnail service for Lambda',
    href: '/blog/sharp-aws-lambda/',
    keywords:
      'sharp linux x64 arm64 libvips serverless aws node.js jpeg without no native dependencies binaries could not load module using runtime',
  },
  {
    topic: 'Photos',
    title: 'Convert JPEG, PNG or WebP in your browser',
    href: '/demo/',
    keywords: 'demo playground jpg images converter',
  },
  {
    topic: 'Pixels',
    title: 'Add a text watermark',
    href: '/guides/text-watermark/',
    keywords: 'label draw print font composite jimp',
  },
  {
    topic: 'Pixels',
    title: 'Make a round avatar in the browser',
    href: '/raw-pixels/#try',
    keywords: 'circle mask alpha transparent png canvas jimp profile picture',
  },
  {
    topic: 'Migration',
    title: 'Switch from Jimp',
    href: '/guides/migrate-from-jimp/',
    keywords:
      'migrate alternative thumbnail cover avatar crop bitmap large images resize out memory heap allocation failed',
  },
  {
    topic: 'Migration',
    title: 'Switch from Sharp',
    href: '/guides/migrate-from-sharp/',
    keywords: 'migrate alternative libvips resize metadata buffer',
  },
  {
    topic: 'Migration',
    title: 'Fix Sharp on Vercel',
    href: '/guides/sharp-vercel/',
    keywords:
      'not working Next.js linux-x64 libvips cannot find module file tracing native dependencies upload',
  },
  {
    topic: 'Migration',
    title: 'Jimp vs Sharp vs PureJsImage for serverless functions',
    href: '/guides/serverless-image-libraries/',
    keywords: 'compare Node.js memory thumbnail JPEG resize Lambda Vercel performance',
  },
  {
    topic: 'Migration',
    title: 'Read and write WebP in Jimp',
    href: '/guides/jimp-webp/',
    keywords:
      'node.js javascript plugin format adapter without wasm webassembly alpha lossless unsupported mime type image',
  },
  {
    topic: 'Migration',
    title: 'Upgrade a Worker from 0.17',
    href: '/guides/upgrade-from-0-17/',
    keywords:
      'purejsimage 0.17.0 0.21.0 0.22.0 0.34.0 cloudflare workers migrate jpeg bytes encodeToSize',
  },
  {
    topic: 'Migration',
    title: 'Give an agent one file in a V8 isolate',
    href: '/guides/isolates/',
    keywords:
      'cloudflare dynamic workers sandbox binding workerd esbuild module pdf cite jpeg tiff node vm',
  },
  {
    topic: 'Migration',
    title: 'Draw a PDF page in a Cloudflare Worker',
    href: '/guides/cloudflare-pdf-page/',
    keywords:
      'cloudflare workers pdf to png jpeg thumbnail preview render 128 mb memory limit isolate edge',
  },
  {
    topic: 'Photos',
    title: 'Set a JPEG size limit in webpack',
    href: '/guides/webpack-jpeg-budget/',
    keywords: 'jpg compress asset bytes budget webpack 5 build minimizer plugin',
  },
  {
    topic: 'Photos',
    title: 'Resize images in Nifra',
    href: '/guides/nifra/',
    keywords: 'imagebackend webp png jpeg accept header cache exif image server',
  },
  {
    topic: 'Photos',
    title: 'Serve JPEG thumbnails in Astro',
    href: '/guides/astro-image-service/',
    keywords: 'image service build server node.js sharp getImage',
  },
  {
    topic: 'Uploads',
    title: 'Resize an upload in Deno and Supabase',
    href: '/guides/deno-supabase/',
    keywords: 'edge function storage jpeg variants thumbnails',
  },
  {
    topic: 'Uploads',
    title: 'Compress a JPEG to 100 KB in Node-RED',
    href: '/guides/node-red/',
    keywords: 'node red flow import byte limit buffer attachment 100kb',
  },
  {
    topic: 'Photos',
    title: 'Find near-duplicate images',
    href: '/guides/find-duplicate-images/',
    keywords: 'similarity compare photos perceptual hash phash jimp hamming distance duplicates',
  },
  {
    topic: 'Photos',
    title: 'Find where a picture is used, also in PDFs',
    href: '/copies/',
    keywords: 'copies crop figure paper folder reused cutout findCopies locate',
  },
  {
    topic: 'Pixels',
    title: 'Turn a PDF page into a PNG and read its words',
    href: '/pdf/',
    keywords:
      'pdf to image jpg png convert render page thumbnail text extract coordinates boxes search pdf.js pdfjs mupdf pdfium poppler openPdfPages scan ocr',
  },
  {
    topic: 'Pixels',
    title: 'Check an answer against the page it came from',
    href: '/cite/',
    keywords:
      'citation source evidence verify quote number value table row heading pdf cite openCitation',
  },
  {
    topic: 'Pixels',
    title: 'Extract values from many PDF reports into one table',
    href: '/guides/one-table-from-many-reports/',
    keywords:
      'batch folder pdfs csv excel spreadsheet data extraction numbers limits test lab evidence citation collectFolder',
  },
  {
    topic: 'Pixels',
    title: 'Find a value in a scanned PDF',
    href: '/guides/read-scanned-pdf/',
    keywords: 'scan ocr tesseract searchable recognize text vision model number words',
  },
  {
    topic: 'Pixels',
    title: 'See what changed between two pictures',
    href: '/compare/',
    keywords: 'compare difference diff before after edit screenshot visual regression ssim',
  },
  {
    topic: 'Pixels',
    title: 'See what a vision model sees',
    href: '/view/',
    keywords: 'claude gpt tokens llm agent zoom overview openView',
  },
  {
    topic: 'Photos',
    title: 'Fix sideways phone photos',
    href: '/blog/sideways-phone-photos/',
    keywords: 'rotate jpeg orientation autoorient exif iphone picture upload rotated',
  },
  {
    topic: 'Photos',
    title: 'Test all 8 EXIF orientations',
    href: '/exif-orientation-test/',
    keywords: 'jpeg jpg fixtures images rotation flip mirror download sample canvas browser',
  },
  {
    topic: 'Photos',
    title: 'Compare browser image orientation',
    href: '/blog/browser-exif-orientation/',
    keywords: 'canvas jpeg png webp exif createimagebitmap chrome firefox webkit',
  },
  {
    topic: 'Uploads',
    title: 'Resize a photo in React before upload',
    href: '/guides/react-image-upload/',
    keywords: 'browser worker compression jpeg file limit preview',
  },
  {
    topic: 'Uploads',
    title: 'Build a thumbnail API',
    href: '/guides/image-endpoints/',
    keywords:
      'express next.js nextjs app router vercel cloudflare workers post jpeg upload endpoint',
  },
  {
    topic: 'Photos',
    title: 'Make responsive images for srcset',
    href: '/resize-image-nodejs/#srcset',
    keywords: 'variants resize multiple sizes jpeg',
  },
  {
    topic: 'Pixels',
    title: 'Put a transparent PNG on white',
    href: '/blog/transparent-png-to-jpeg/',
    keywords: 'alpha flatten black background convert jpeg jpg transparent turns',
  },
  {
    topic: 'Uploads',
    title: 'Compress images in a Web Worker',
    href: '/compress-image-before-upload/#worker',
    keywords: 'browser off thread file resize freezes unresponsive UI blocking',
  },
  {
    topic: 'Uploads',
    title: 'Resize files with Uppy',
    href: '/compress-image-before-upload/#uppy',
    keywords: 'browser upload preprocessor plugin',
  },
  {
    topic: 'Uploads',
    title: 'Set a WebP size limit',
    href: '/compress-image-before-upload/#webp',
    keywords: 'compress upload encode bytes quality',
  },
  {
    topic: 'Photos',
    title: 'How a JPEG resize saves memory',
    href: '/#memory-model',
    keywords: 'baseline progressive rows heap out of memory large files Lambda',
  },
  {
    topic: 'Photos',
    title: 'Find out why a JPEG got bigger',
    href: '/blog/jpeg-file-size/',
    keywords: 'jpg compress compression quality file size',
  },
  {
    topic: 'Photos',
    title: 'Keep EXIF or ICC data',
    href: '/api/#preservation',
    keywords: 'metadata profile color photo gps',
  },
  {
    topic: 'Pixels',
    title: 'Choose PNG palette and filter options',
    href: '/api/#options',
    keywords: 'quantize compression colors quality',
  },
  {
    topic: 'Pixels',
    title: 'See how PNG, WebP and Zstd got faster',
    href: '/blog/faster-javascript-image-codecs/',
    keywords:
      'dithering lossless compression research papers math benchmarks LZ77 speed JavaScript',
  },
  {
    topic: 'Photos',
    title: 'Check format and animation support',
    href: '/codecs/',
    keywords: ['read write codec convert images apng jxl heif heic', ...codecNames].join(' '),
  },
  {
    topic: 'Science',
    title: 'Explore a microscopy dataset',
    href: '/scientific/',
    keywords: 'scientific raster medical dicom fits viewer',
  },
  {
    topic: 'Science',
    title: 'Read TIFF strips and tiles',
    href: '/tiff/',
    keywords: 'ome tiff pages regions',
  },
  {
    topic: 'Science',
    title: 'Measure two heights on a HeLa cell',
    href: '/scientific/gsf/',
    keywords: 'surface microscope microscopy GSF nanometres 7.81 nm gwyddion',
  },
  {
    topic: 'Science',
    title: 'Reassemble a nucleus across four tiles',
    href: '/scientific/patches/#image76',
    keywords: 'microscopy fluorescence image76 manual labels nuclei patches seams',
  },
  {
    topic: 'Science',
    title: 'Read a window of a Sentinel-2 image',
    href: '/geo/#satellite',
    keywords: 'geotiff satellite map stac region pixel range',
  },
  {
    topic: 'Science',
    title: 'Open a whole-slide image',
    href: '/wsi/',
    keywords: 'pathology svs viewer pyramid microscopy',
  },
  {
    topic: 'Science',
    title: 'Inspect geographic rasters',
    href: '/geo/',
    keywords: 'geo geotiff map elevation geospatial',
  },
  {
    topic: 'Science',
    title: 'Browse OME-Zarr volumes',
    href: '/ome-zarr/',
    keywords: 'ome zarr microscopy multidimensional viewer',
  },
  {
    topic: 'Pixels',
    title: 'Inspect an HDR image',
    href: '/hdr-surgery/',
    keywords: 'gain map radiance hdr viewer',
  },
  {
    topic: 'Uploads',
    title: 'Compress a JPEG in one HTML file',
    href: '/compress-image-before-upload/#html',
    keywords:
      'no build step without bundler import map cdn unpkg esm.sh script type module single html file chat sandbox agent',
  },
  {
    topic: 'Science',
    title: 'Measure GSF heights in one HTML file',
    href: '/scientific/gsf/#html',
    keywords:
      'no build step without bundler import map cdn unpkg single html file afm surface height nanometres agent',
  },
  {
    topic: 'Science',
    title: 'Read a FITS cube plane in one HTML file',
    href: '/scientific/fits/#html',
    keywords:
      'no build step without bundler import map cdn unpkg single html file telescope cube bscale bzero min max mean agent',
  },
]
