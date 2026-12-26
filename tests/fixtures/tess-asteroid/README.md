# TESS rows that follow an asteroid

Three small pieces of NASA TESS cutouts around the asteroid (929) Algunde. The fast tests and a
browser test read them. Together they take 216 kB. The npm package does not contain them.

| File | Rows and columns | What the rows are for |
| --- | --- | --- |
| `sector72-ccd2.fits.gz`, 35 kB | 11 rows, all 16 columns | Quality flags, some missing numbers and only missing numbers |
| `sector72-ccd3.fits.gz`, 120 kB | 151 rows, nine columns | A batch of 128 rows that ends inside the table, missing numbers, quality flags |
| `sector92-ccd4.fits.gz`, 47 kB | 15 rows, all 16 columns | Another sector, a crop position next to a half pixel, crops over the edge of the detector |

The samples are unchanged. HDU 0 and HDU 2 are complete copies. The header of HDU 1 has a new row
count, new checksums and two HISTORY lines. The nine-column piece also leaves out the cards of the
other columns. `expected.json` holds what Astropy 8.0.3 reads in these rows. No value in it comes
from PureJsImage.

[How to make them again, the source, the credit and the terms of use](../../../benchmark/astronomy/TESS-ASTEROID.md)
