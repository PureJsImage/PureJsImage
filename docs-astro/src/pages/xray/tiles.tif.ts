import { picture } from '../../../../benchmark/isolates/pictures.mts'

export async function GET() {
  return new Response(Uint8Array.from(await picture('tiles')), {
    headers: { 'Content-Type': 'image/tiff' },
  })
}
