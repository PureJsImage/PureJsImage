# Resize a JPEG and fit it into 500 KB

[Open this starter in StackBlitz](https://stackblitz.com/fork/github/PureJsImage/PureJsImage/tree/main/examples/jpeg-upload)
or copy this directory to an empty folder outside the repository.
For local use, run the commands below with Node.js 22.12 or newer.

## Browser

```sh
npm install
npm run dev
```

Open the local address and choose a JPEG. The page reports the encoded byte
count. The file stays local. Use the prepared `FormData` as the body of your
own POST request when you have an endpoint. Validate the upload on the server.

To check that it works, choose the [sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg)
(1400 × 864, 231,879 bytes). The page should say `Ready to upload` with about
319,000 bytes. The exact count varies a little between browsers and versions.
It is larger than the original because the starter tries quality 90 first and
lowers it only when the result is over 500,000 bytes.

If the page says `No file to upload. Try a smaller JPEG.`, the file is not a
JPEG it can read, is over the input limits below or does not fit in 500,000 bytes.

## Node.js

After `npm install`, copy `upload.ts` to `upload.mjs`. It uses JavaScript syntax and runs in Node.js 22.
Pass the path to a JPEG. The script refuses to overwrite an existing output file.

```sh
node upload.mjs photo.jpg
```

Open `upload.jpg` and compare it with the original. The terminal prints the
encoded bytes, chosen quality and number of attempts. Both examples accept a
JPEG up to 12,000,000 bytes and 24 million pixels. They allow a smaller width
when quality 45 still misses the target. If no attempt fits, no file is written.

For a fixed bounding box instead, import `thumbnail` from `thumbnail.ts` in a
TypeScript project and pass JPEG bytes. See the [Node.js guide](https://purejsimage.com/resize-image-nodejs/)
and [interactive compressor](https://purejsimage.com/compress-image-before-upload/).
