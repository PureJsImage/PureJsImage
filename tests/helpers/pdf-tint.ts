import { draw, gray, pdf, streamObject } from './pdf.ts'

export function tintPicture(
  inks: number,
  fn: string,
  data: string,
  alternate = '/DeviceRGB',
  extra = '',
  attrs = '',
) {
  const names = ['Black', 'Cyan', 'Magenta', 'Yellow', 'Gold', 'Silver'].slice(0, inks)
  const space = inks === 0 ? '/Separation /Spot' : `/DeviceN [/${names.join('/')}]`
  return pdf(draw, gray(data, `/ColorSpace [${space} ${alternate} 6 0 R ${attrs}] ${extra}`), '', [
    fn,
  ])
}
export function calc(inks: number, outputs: number, program: string) {
  return streamObject(
    `/FunctionType 4 /Domain [${'0 1 '.repeat(inks)}]/Range [${'0 1 '.repeat(outputs)}]`,
    `{ ${program} }`,
  )
}
export function inkSamples() {
  return [
    tintPicture(1, calc(1, 4, '0 0 0 4 -1 roll'), '\0\xff', '/DeviceCMYK'),
    tintPicture(
      2,
      streamObject(
        '/FunctionType 0/Domain[0 1 0 1]/Range[0 1 0 1 0 1]/Size[2 2]/BitsPerSample 8',
        '\0\0\0\xff\0\0\0\xff\0\xff\xff\xff',
      ),
      '\x80\x40\x40\xff',
    ),
    tintPicture(0, '<</FunctionType 2/Domain[0 1]/C0[1 1 0]/C1[0 0 1]/N 2>>', '\x40\x80'),
    tintPicture(
      0,
      '<</FunctionType 3/Domain[0 1]/Bounds[.5]/Encode[0 1 1 0]/Functions[<</FunctionType 2/Domain[0 1]/N 1>><</FunctionType 2/Domain[0 1]/N 2>>]>>',
      '\x33\xcc',
      '/DeviceGray',
    ),
    tintPicture(4, calc(4, 3, 'add 2 div'), '\0\xff\x20\x80\xff\x80\0\0'),
    tintPicture(
      6,
      calc(6, 3, 'add 2 div 5 1 roll add 2 div 4 1 roll add 2 div exch 3 1 roll exch'),
      '\0\0\xff\xff\x22\x44\x02\x04\xff\x01\x80\x80',
      '/DeviceRGB',
      '',
      '<</Subtype/NChannel/Colorants<<>>>>',
    ),
  ] as const
}
