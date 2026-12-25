# @purejsimage/vite changelog

## Unreleased

## 0.1.2 - 2026-12-24

- Accept every PureJsImage version from 0.24.0 up to 1.0, so a new version of the library no longer needs a new version of
  this package. A project that has PureJsImage 0.26.0 or newer keeps one copy of it.
- The filename hash of a recompressed JPEG now includes the PureJsImage version, so an update gives the file a new URL.

## 0.1.1 - 2026-12-16

- Support PureJsImage 0.25.x while keeping support for 0.24.x.
- Give recompressed JPEGs a new filename hash for the updated encoder.

## 0.1.0 - 2026-12-15

- Compress emitted JPEG assets to a byte limit in Vite production builds.
