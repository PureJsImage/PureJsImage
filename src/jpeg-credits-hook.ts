// The JPEG entry owns the EXIF parser. Other codecs only need the selection hook.
export const selectJpegCredits = Symbol.for('purejsimage.selectJpegCredits')
