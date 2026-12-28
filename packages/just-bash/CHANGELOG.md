# @purejsimage/just-bash changelog

## Unreleased

## 0.2.0 - 2026-12-28

- Let the host pass a scan reader in `words` for `text` and `cite`. This needs PureJsImage 0.32.0 or newer.
- Reserve the name of a new file before it is written, so that a command without `--overwrite` does not replace a file
  that another program made in the meantime.

## 0.1.0 - 2026-12-25

- Add `purejsimage()`, a command for just-bash with `inspect`, `view`, `text` and `convert`. It reads and writes only the
  files of the shell, and takes and gives bytes through pipes.
- Set limits for file size, pixels and output with `limits`.
- Add examples for just-bash alone and for the AI SDK, with a tool that shows the picture to the model.
