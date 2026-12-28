# Pairs with known changes

These scripts make the test set of `purejsimage compare OLD NEW`. Every pair has a `truth.json` that says what changed.

- `folders.ts` makes pairs of folders. Photos are saved again, made smaller, cut, made brighter, edited, exchanged, mirrored, renamed or left out.
- `documents.ts` makes pairs of PDF files with Chrome, ReportLab, Cairo and LibreOffice. Values, rows, paragraphs, photos, dates and the order of the pages change.
- `catalogs.ts` makes pairs of catalogs. Products go to other pages, and get other prices, notes and photos. `--named 0.6` leaves
  out the code of 40 of 100 products, and `--tight` puts them close to each other.
- `make.ts` also makes unchanged pairs. They count false alarms.

An edit is kept only when it is still easy to see in the finished file: the mean difference of some 5 by 5 pixels is at least 24 of 255.

The photos come from a local copy of [imazen/codec-corpus](https://github.com/imazen/codec-corpus). Its `LICENSE` file lists the license of each folder. The pairs stay outside git.

```sh
node benchmark/changes/make.ts /tmp/pairs --half seen --part folders --count 14
node benchmark/changes/make.ts /tmp/pairs --half seen --part documents --count 20
node benchmark/changes/make.ts /tmp/pairs --half seen --part unchanged
node benchmark/changes/score.ts /tmp/pairs/seen
node benchmark/changes/make.ts /tmp/catalogs --half seen --part catalogs --count 20
node benchmark/changes/score.ts /tmp/catalogs/seen --part catalogs
```

The set has two halves that share no photo. The seen half is for building. The unseen half gets a random seed that nobody looks at, and it is counted once:

```sh
node -e "require('fs').writeFileSync('/tmp/seed', String(require('crypto').randomInt(2**31)))"
node benchmark/changes/make.ts /tmp/pairs --half unseen --part folders --seed-file /tmp/seed
```

Set `CHANGES_CORPUS` to the photos, `CHANGES_TWINS` to a folder with look-alike pictures, and `CHANGES_PYTHON` to a Python with ReportLab, pycairo and Pillow.
