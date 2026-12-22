# Check picture positions

Use Node 26 and the pinned development packages. No files are downloaded. Set `C` to the local
codec corpus root, `S` to the materialized scientific corpus and `D` to an empty work directory.
Use `dev` while changing the matcher. Reserve `held` for the final measurement.

```sh
node benchmark/image-relations/measure.ts "$C" dev 0 2 3
node benchmark/image-relations/scientific.ts "$S" dev
node --expose-gc benchmark/image-relations/cost.ts "$C" other
node benchmark/image-relations/cost.ts "$C" other chrome
```

The last three arguments to `measure.ts` are the first source, the exclusive end and the number of
extra unrelated pairs per source. Run short ranges in separate processes. The columns are source
number, change, answer, maximum corner error divided by the longer side of the whole, maximum
error in pixels, milliseconds, matching area as a fraction of the part, kind and fraction of the
labelled box covered by the reported rectangles. Errors only apply to positive pairs. A miss
has infinite error. Unrelated rows end after the answer.

The split hashes the base name with seed 73119. Remainder zero modulo three is held out.
The source lists use CLIC 2025, gb82-sc, QOI web screenshots and the first 60 CID22 names.
The remaining CID22, KADID and gb82 files give unrelated pictures. Backgrounds and index
distractors come from the same split. The script uses Sharp to make gray test planes up to
960 pixels per side and to make copies. The measured code starts with those decoded samples.
The gray crop uses JPEG quality 45. The simulated 16-bit and float planes differ by an affine
change of units. Scientific files also go through the public reader in `scientific.ts`.

Count a placement only if its maximum error is below 1%. For screenshots and shared pages,
measure the corners of the placed image. The ten ordinary prototype changes exclude
`crop25` and `screen`. Report those two separately, along with the new cases.
`layout` uses a common header and `strips` compares adjacent parts of a picture.
Neither belongs in the unrelated count. A shared region is not proof of common origin.

## Index

Build ten chunks of 500 in the same directory. The query reads the first two chunks and then
all ten. Run it in short ranges as for the pair measurement.

```sh
for start in 0 500 1000 1500 2000 2500 3000 3500 4000 4500
do
  node benchmark/image-relations/index.ts "$C" dev "$D" add "$start" "$((start+500))"
done
node benchmark/image-relations/index.ts "$C" dev "$D" query 0 2
```

Build lines give the total number, number of original files, saved bytes, resident typed array
bytes and elapsed milliseconds including the first lookup. The remaining entries are generated
mosaics. Query lines give the index size, source number, change, rank and milliseconds.
Rank zero means the source missed the first 20. The index stores numeric ids. Keep file names
separately and verify the candidates with `locate`.

## Cost and color

`cost.ts` makes two 4000 by 3000 gray planes. Use `same`, `mirror` and `other` to test full-frame
matches and an unsuccessful search. Each invocation runs once cold and three more times.
Node reports milliseconds, live ArrayBuffer bytes after matching and process peak RSS in KiB
including the fixture maker. The separate allocation pass sums explicit typed array constructors
inside the matcher. It excludes the two inputs, decoder and JavaScript objects.
The browser uses the same matcher and input bytes. All requests are handled by the test.

`color.ts` prints 1000 seeded rows of two Lab triples and the calculated CIEDE2000 difference.
Compare the last column with scikit-image's `deltaE_ciede2000` on the first and second triples.
