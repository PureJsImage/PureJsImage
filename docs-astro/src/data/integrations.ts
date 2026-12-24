export const integrations = [
  {
    slug: 'jimp-webp',
    published: true,
    title: 'Read and write WebP in Jimp',
    description:
      'Keep your Jimp plugins and add a JavaScript format for still WebP. Write a lossy preview or a lossless image with transparency.',
    runtime: 'Node.js',
    guide: '/guides/jimp-webp/',
    alternative: 'Register a WebP format by hand',
    keywords: 'format plugin createJimp',
  },
  {
    slug: 'express',
    published: true,
    title: 'Check and resize uploads in Express',
    description:
      'Decode an image from a raw request body or a Multer memory upload. Reject broken images before you save a thumbnail.',
    runtime: 'Node.js',
    guide: '/guides/image-endpoints/',
    alternative: 'Serve a JPEG from an Express route',
    keywords: 'middleware validateImage processImage imageEndpoint',
  },
  {
    slug: 'uppy',
    published: true,
    title: 'Limit JPEG uploads in Uppy',
    description:
      'Compress a local JPEG in the browser before the uploader runs. Stop the upload if the encoded file still exceeds the byte limit.',
    runtime: 'Browser',
    guide: '/compress-image-before-upload/#uppy',
    alternative: 'Write an Uppy preprocessor',
    keywords: 'ImageOptimizer plugin maxBytes',
  },
  {
    slug: 'node-red',
    published: true,
    title: 'Process images in a Node-RED flow',
    description:
      'Pass an image Buffer to a node, resize it or read its dimensions, and route failures to a Catch node. Leave settings.js unchanged.',
    runtime: 'Node-RED',
    guide: '/guides/node-red/',
    alternative: 'Fit a JPEG into 100 KB with a Function node',
    keywords: 'palette automation msg.payload',
  },
  {
    slug: 'webpack',
    published: true,
    title: 'Limit JPEG size in webpack builds',
    description:
      'Keep each emitted JPEG under a byte limit without resizing it. Report the file that failed when compression cannot meet the limit.',
    runtime: 'webpack 5',
    guide: '/guides/webpack-jpeg-budget/',
    alternative: 'Add a JPEG minimizer by hand',
    keywords: 'JpegBudgetPlugin compression asset resource maxBytes',
  },
  {
    slug: 'vite',
    published: true,
    title: 'Compress JPEGs during a Vite build',
    description:
      'Add jpegBudget() to your Vite config to cap JPEGs at 150,000 bytes each. Keep your existing HTML, CSS and JavaScript imports.',
    runtime: 'Vite 8',
    guide: '/guides/webpack-jpeg-budget/#limits',
    alternative: 'Choose a JPEG size and quality limit',
    keywords: 'vite-plugin jpegBudget optimization assets maxBytes',
  },
  {
    slug: 'astro',
    published: true,
    title: 'Serve JPEG thumbnails on demand in Astro',
    description:
      'Choose local photos and widths for your Node.js server. Keep Sharp for static pages and serve thumbnails without native addons at runtime.',
    runtime: 'Astro 7',
    guide: '/guides/astro-image-service/',
    alternative: 'Build a service for one local photo',
    keywords: 'jpegService getImage image service assets SSR',
  },
  {
    slug: 'pi',
    published: false,
    title: 'Let Pi look at TIFF, PDF and PSD files',
    description:
      'Give the Pi coding agent a tool that shows pictures from files it cannot open itself. It asks which plane of a stack you mean and zooms into small details.',
    runtime: 'Pi',
    guide: '/view/',
    alternative: 'Look at a picture with the command',
    keywords: 'coding agent extension purejsimage_look vision pi-package',
  },
  {
    slug: 'ai-sdk',
    published: false,
    title: 'Show images and PDF pages to a model with the AI SDK',
    description:
      'Add a tool to generateText or streamText that shows a page, a figure or a detail of a file, and finds words in a PDF. Works with folders, uploads and browsers.',
    runtime: 'AI SDK 7',
    guide: '/pdf/',
    alternative: 'Draw a PDF page in your own code',
    keywords: 'vercel ai tool agent purejsimage_look imageTools vision multimodal',
  },
  {
    slug: 'just-bash',
    published: false,
    title: 'Open images and PDF pages in just-bash',
    description:
      'Give an agent in the just-bash sandbox a command that inspects, views, crops and converts images and PDF pages. It reads and writes only the files of the sandbox.',
    runtime: 'just-bash 3.6',
    guide: '/cli/',
    alternative: 'Use the command line on your computer',
    keywords: 'sandbox shell bash agent virtual filesystem bash-tool eve flue command',
  },
] as const
