# Draw a PDF page in a Cloudflare Worker

Send a PDF and get one page back as PNG or JPEG. The Worker uses PureJsImage 0.32.0, which is plain
JavaScript. It needs no native file, no WebAssembly and no browser service.

You need the Workers Paid plan. A page took 0.2 to 4.3 s of CPU time in our tests, and the Free plan stops a
request after 10 ms. We tested this in workerd on our own machine. We did not deploy it.

## Try it

Copy this folder and run these commands inside it with Node.js 24.

```sh
npm install
npm start
```

In a second terminal, send one of your PDF files:

```sh
curl --fail-with-body --data-binary @paper.pdf --output page.png "http://localhost:3000/?page=1&width=800"
```

| Part of the address | Default | Values |
| --- | --- | --- |
| `page` | 1 | From 1 |
| `width` | 800 | 1 to 1,200 pixels |
| `format` | `png` | `png`, `jpeg` |

`X-Pages` in the answer is the number of pages. `X-Notes` names up to 20 things that can look different, such as a
font that is not in the file. Read it with `decodeURIComponent`.

## What the Worker refuses

| Status | Reason |
| --- | --- |
| 400 | A wrong `page`, `width` or `format`, or an upload that is incomplete or takes over 30 s |
| 411 | No `Content-Length` |
| 413 | A file over 12 MB, or a page that needs more memory or work than the limits allow, such as a large map |
| 422 | Not a PDF, a PDF with a password, or a page that is not there |
| 503 | Another page is being read or drawn. Send it again after 2 s. |

An isolate has 128 MB, and requests can share it. So the Worker reads and draws one page at a time. Our
[measurements](../../docs/cloudflare-pdf-page.md) show which pages fit.

## Test it

`npm test` starts the Worker in workerd. It draws a small PDF, checks pixels of the PNG and the JPEG, and checks
the refusals. It also checks that a slow upload does not hold up the next page for long.

`npm run memory -- paper.pdf 1 800` measures one page of your own file. It samples the JavaScript heap and
ArrayBuffers before, during and after the job and prints the highest sample, the memory of the process and the CPU time. It needs Linux. workerd does not stop at 128 MB on your
machine, so run this before you raise `maxWorkingBytes`.

## Before you deploy

- Add authentication and a rate limit. Every request costs CPU time.
- Store finished pages, for example in R2, so that you draw each page once.
- To read the PDF from R2, check `size` of the object against `maxInputBytes` before you call `arrayBuffer()`. This
  example does not test R2.
