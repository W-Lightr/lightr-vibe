// Ambient declarations for the vendored Playwright parser. Its `yaml` import
// is type-only, so no runtime package is required (or bundled). The members
// are intentionally `any`: this file only keeps `tsc --noEmit` happy in
// editors and never participates in the bundle.
/* eslint-disable @typescript-eslint/no-explicit-any */
declare module 'yaml' {
  export type ParseOptions = any
  export type Range = any
  export type YAMLError = any
  export type YAMLSeq<T = any> = any
  export type YAMLMap<K = any, V = any> = any
  export type Scalar<T = any> = any
  export const parseDocument: any
  export const LineCounter: any
  export const Scalar: any
  export const YAMLMap: any
  export const YAMLSeq: any
  export const YAMLError: any
  export const Range: any
}
