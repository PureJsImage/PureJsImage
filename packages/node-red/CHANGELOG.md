# @purejsimage/node-red changelog

## Unreleased

## 0.1.3 - 2026-12-24

- Accept every PureJsImage version from 0.24.0 up to 1.0, so a new version of the library no longer needs a new version of
  this package. A project that has PureJsImage 0.26.0 or newer keeps one copy of it.

## 0.1.2 - 2026-12-16

- Support PureJsImage 0.25.x while keeping support for 0.24.x.

## 0.1.1 - 2026-12-15

- Add the PureJsImage logo and links to the package guide and API. Update npm search keywords.

## 0.1.0 - 2026-12-15

- Add Node-RED nodes for image information, validation, resizing, conversion
  and compression to a byte limit. Handle processing errors with Catch.
- Include a photo flow in Import → Examples. Expose quality and fallback
  width in the editor and reject multi-picture JPEGs.
