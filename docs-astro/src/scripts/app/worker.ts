import { startWorker } from '../worker-message.ts'
import type { Message } from './protocol.ts'

startWorker<Message>(import('./runtime.ts'))
