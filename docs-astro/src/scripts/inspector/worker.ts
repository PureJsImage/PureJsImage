import { startWorker } from '../worker-message.ts'

startWorker<unknown>(import('./runtime.ts'))
