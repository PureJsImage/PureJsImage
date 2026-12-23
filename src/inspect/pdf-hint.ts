export const pdfHint = (page: number) =>
  `For the whole page, import { openPdfPages } from 'purejsimage/pdf-pages' and use await (await openPdfPages(file)).draw(${page}, { width: 952 }). Or run purejsimage view paper.pdf --page ${page}.`
