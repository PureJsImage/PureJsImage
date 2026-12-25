# Draw a PDF page in a Cloudflare Worker

## Quick Answer

Yes, most PDF pages can become a PNG or JPEG inside a Worker. We drew 161 pages of 96 public PDF files with a limit
for each page. 151 were drawn, and 144 of these needed less than 64 MB of the 128 MB that a Worker has. Some large maps
need too much memory. The Worker refuses them with HTTP 413.

- You need the Workers Paid plan. A page took 0.2 to 4.3 s of CPU time, and the Free plan allows 10 ms.
- Draw one page at a time in an isolate. Requests can share its 128 MB.
- Copy the tested [example](../examples/cloudflare-pdf-page/). It uses version 0.31.0.

We measured in workerd, the runtime of Cloudflare, on our own machine. We did not deploy the Worker.

## Draw a page

```sh
git clone --depth 1 --filter=blob:none --sparse https://github.com/PureJsImage/PureJsImage.git
git -C PureJsImage sparse-checkout set examples/cloudflare-pdf-page
cp -R PureJsImage/examples/cloudflare-pdf-page pdf-page
cd pdf-page
npm install
npm start
```

In a second terminal, send our two-page sample:

```sh
curl -fsS https://purejsimage.com/demo-data/app/pdf/sample.pdf -o paper.pdf
curl --fail-with-body --data-binary @paper.pdf --output page.png "http://localhost:3000/?page=1&width=800"
```

`page.png` is 800 × 1,036 pixels. The [Worker](../examples/cloudflare-pdf-page/worker.ts) reads the PDF from the request
and draws the page with `openPdfPages`. The important part is the limit:

```ts
const paper = await openPdfPages(pdf, {
  limits: { maxInputBytes: 12_000_000, maxWorkingBytes: 32 * 1024 * 1024 },
})
const page = await paper.draw(1, { width: 800 })
```

`maxWorkingBytes` counts the paths, the fonts and the pictures of a page. A page that needs more fails with the code
`LIMIT_EXCEEDED`. In our tests these pages stopped at 45 to 62 MB. The default is 128 MiB, which is too much for a Worker.

## Which pages fit

Page 1 of seven public files, 800 and 1,200 pixels wide. Each run used a new workerd process. Memory is the highest of
three runs, and CPU time is the middle one.

| Page | File | Heap and ArrayBuffers | Process above an idle Worker | CPU time |
| --- | --- | --- | --- | --- |
| Text, [SciPy paper](https://arxiv.org/abs/1907.10121) | 1.4 MB | 29 and 28 MB | 46 and 61 MB | 0.5 and 0.7 s |
| Scan with a JPEG picture, [NASA report](https://ntrs.nasa.gov/citations/19930081788) | 10.6 MB | 41 and 49 MB | 62 and 85 MB | 0.9 and 1.4 s |
| Many fonts, [Japanese R sheet](https://github.com/rstudio/cheatsheets/blob/1e5e2bd9b63d49237f9191684c4cfabaeb130783/translations/japanese/factors_ja.pdf) | 1.5 MB | 45 and 49 MB | 64 and 72 MB | 1.9 and 2.2 s |
| JPEG 2000 pictures, [USGS fact sheet](https://pubs.usgs.gov/publication/fs20203001) | 1.3 MB | 41 and 65 MB | 90 and 102 MB | 2.9 and 3.6 s |
| Map, [Puerto Rico aquifer](https://pubs.usgs.gov/publication/sim3455) | 4.3 MB | 54 and 64 MB | 92 and 100 MB | 4.1 and 4.2 s |
| Scan with JPEG 2000 and JBIG2, [NIST standard](https://nvlpubs.nist.gov/nistpubs/Legacy/FIPS/fipspub81.pdf) | 1.9 MB | 71 and 75 MB | 98 and 112 MB | 1.8 and 2.4 s |
| Map, [Sleetmute quadrangle](https://pubs.usgs.gov/publication/sim3450) | 1.4 MB | Refused at 54 MB | 65 and 64 MB | 0.7 and 0.6 s |

Without the limit, the last map needed 105 MB at 800 pixels and 111 MB at 1,200. That leaves too little room. Two larger
maps needed 93 to 169 MB and 16 to 18 s of CPU time.

We also sent page 1 of 96 public files and a middle page of the 65 files with more than one page. The width was 1,200
pixels.

| Result | Pages |
| --- | --- |
| Drawn with less than 64 MB | 144 |
| Drawn with 70 to 92 MB | 7 |
| Refused with 413, because the page needs more than the limit | 4 |
| Refused with 413, because the file is over 12 MB | 6 |

The seven pages in the second row are scans or have large pictures. `maxWorkingBytes` does not count the memory that
the JPEG 2000 and JBIG2 decoders use while they work. The process grew by up to 120 MB for such a page. If you expect
many scans, test your own files first.

## How we counted

- Cloudflare allows [128 MB for each isolate](https://developers.cloudflare.com/workers/platform/limits/#memory), "including the JavaScript heap
  and WebAssembly allocations". The page does not name ArrayBuffers. We count them, because they hold the pixels.
- workerd on your machine does not stop at 128 MB. The [memory script](../examples/cloudflare-pdf-page/memory.ts) stops the
  Worker after each 2 MB of new arrays and asks the inspector for the heap and the ArrayBuffers.
- The process number is the highest memory of workerd minus its memory before the request. It includes garbage that
  V8 has not collected yet.
- The machine was an Intel i7-10700, busy with other work, on 2026-12-24. CPU times on Cloudflare will be different.

The Worker with the library is 2.3 MB, and 0.55 MB with gzip. Cloudflare allows 64 MiB. Its start took 0.2 s in
Wrangler on our machine, and Cloudflare allows 1 s.

## When to use something else

Draw large maps and files over 12 MB on a server where you can choose the memory, with the same
[`openPdfPages`](draw-pdf-pages.md) call in Node.js. If many people open the same page, store the finished picture, for
example in R2, and draw it once.
