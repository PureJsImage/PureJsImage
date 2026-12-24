# @purejsimage/astro changelog

## Unreleased

## 0.1.2 - 2026-12-24

- Accept every PureJsImage version from 0.24.0 up to 1.0, so a new version of the library no longer needs a new version of
  this package. A project that has PureJsImage 0.26.0 or newer keeps one copy of it.
- Change the default thumbnail cache version to `3`, because PureJsImage 0.29.0 and newer write different JPEG bytes.

## 0.1.1 - 2026-12-16

- Support PureJsImage 0.25.x while keeping support for 0.24.x.
- Change the default thumbnail cache version to `2` for the updated JPEG encoder.

## 0.1.0 - 2026-12-15

- Serve on-demand JPEG thumbnails from local images with Astro on Node.js.
