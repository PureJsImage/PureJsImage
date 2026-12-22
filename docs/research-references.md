# Research references

Papers that led to changes in the codecs and readers.

### Lossless WebP encoding

Yingquan (Cody) Wu’s [*Improved LZ77 Compression with Match-Length-Dependent Sliding Windows*](https://arxiv.org/abs/2610.06530v1)
(2026, [revised preprint](https://arxiv.org/abs/2610.06530v2)) inspired the
[lossless WebP encoder changes in PR #78](https://github.com/PureJsImage/PureJsImage/pull/78).
Wu studied how far back to search for a match of a given length. PureJsImage
also estimates whether copying the extra pixels in a longer match saves enough
bits to cover the cost of a greater distance. The [WebP benchmark report](../benchmark/webp/lossless.md)
explains how we chose and tested this rule.

### TIFF and scientific image decoding

Three questions guided the [decoder experiments in PR #79](https://github.com/PureJsImage/PureJsImage/pull/79).
The [benchmark report](../benchmark/decompression/README.md) measures each change separately.

- **How can a copy repeat bytes it is still writing?** Yakiv Shavidze’s
  [GPU LZ77 study, §V](https://arxiv.org/abs/2608.10188) describes overlapping
  matches as repeating patterns. His [study of random access, §III.B](https://arxiv.org/abs/2609.16731)
  covers earlier CPU implementations. Our LZ4 and Zstandard decoders can double
  the number of available bytes with each copy.
- **Where does Huffman decoding spend time?** Igor Zavadskyi and Maksym Kovalchuk’s
  [*Engineering a Faster Huffman Decoder*](https://doi.org/10.1109/DCC66757.2026.00029)
  prompted us to measure table lookups and bit buffering separately. In Zstandard,
  packing the table helped only when we also changed how we refilled the bit buffer.
- **How much time goes into rearranging data?** Zhuoxun Yang and colleagues’
  [work on scientific compression with GPUs](https://doi.org/10.1145/3806645.3807811)
  prompted us to measure this step separately from decompression. Our Blosc
  decoder reverses the [Bitshuffle matrix transpose](https://github.com/kiyo-masui/bitshuffle/blob/54b949450d3c8fbac57d7968d4a4c35861cc038a/README.rst#L14-L25)
  eight bytes at a time.

### PNG and JPEG decoding

The [benchmark report](../benchmark/jpeg-png-decode/README.md) shows which images
decoded faster after [PR #80](https://github.com/PureJsImage/PureJsImage/pull/80)
and which took longer. Pixel hashes and layouts matched the previous decoder
on all 138 inputs.

- **PNG palettes.** [Arm’s example](https://developer.arm.com/documentation/101964/latest/)
  shows how to turn palette indices into pixels. After our first prototype,
  [FastPair](https://arxiv.org/abs/2609.15034) by Isaacs et al. prompted us to
  measure palette lookups and pixel writes separately. Like Daniel Lemire’s
  [Base64 decoder](https://arxiv.org/abs/2610.17406), our decoder processes
  valid groups together. If a group contains a bad index, it checks one pixel
  at a time to report the first error.
- **PNG filters.** The decoder now shares a lookup table with
  [our encoder](https://github.com/PureJsImage/PureJsImage/commit/2e8befb0960fe65d1adc9fec05cfa0618495af1d)
  to compute the [Paeth predictor](https://www.w3.org/TR/png-3/#9Filters).
- **ICC color conversion.** We skip a calculation when we can prove that the
  other two color channels cannot change the output byte. We developed this
  check independently of [Certunda](https://arxiv.org/abs/2612.12468), where
  Zhang et al. use bounds to verify rounding in neural networks.
- **JPEG color conversion.** Park and Nagarakatte’s
  [RLIBM paper](https://arxiv.org/abs/2510.13426) describes how to choose
  coefficients that preserve rounded results. Our integer conversion matches
  the previous RGB output for [all 16,777,216 YCbCr combinations](../tests/jpeg-ycbcr.test.ts).
