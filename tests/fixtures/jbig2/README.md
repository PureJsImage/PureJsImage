# JBIG2 mask

`papuan-i-p45.jb2` is the text mask on page 45 of Ferdinand von Mueller's
[Descriptive notes on Papuan plants I](https://commons.wikimedia.org/wiki/File:Descriptive_notes_on_Papuan_plants_(IA_DescriptivenoteIMuel).pdf).
The Internet Archive scan is in the public domain. The stream starts at byte
1594096 of the PDF and has 32362 bytes. Its SHA-256 is
`cd32b9d2ef96ed875d95640dab21173f9e9a4c0b4f267d578abb1582441258d4`.

Run `pdfimages -f 45 -l 45 -jp2 book.pdf page` with Poppler. To reproduce
the test hash, skip the PBM header, invert the mask bits and clear the low
bit of the last byte of each row. Each row has 1583 pixels in 198 bytes.
