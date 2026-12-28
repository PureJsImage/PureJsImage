import { unsupportedOperation } from '../../errors.ts'

export const otherFile = () =>
  unsupportedOperation('This entry reads PDFs only. Use purejsimage/cite for other files.')
