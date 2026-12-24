export default {
  // PureJsImage loads parts of its codecs on demand. Keep them in the worker's own file.
  // Safari would run a worker twice if its parts import from the main file.
  worker: {
    format: 'es',
    rolldownOptions: { output: { codeSplitting: false } },
  },
  // Discover worker imports before the first selection so Vite won't reload the page mid-resize.
  optimizeDeps: {
    include: ['purejsimage/browser', 'purejsimage/codecs/jpeg', 'purejsimage/encode-to-size'],
  },
}
