// Local, minimal replacement for playwright-core 1.52.0's
// `packages/playwright-core/src/utils/isomorphic/builtins.ts`.
//
// The vendored aria snapshot modules import only `Map` and `Set` from this
// module. Upstream also captures `eval` and timer globals so its injected
// script can survive page tampering. The Lightr agent world is isolated from
// the page realm, so that hardening is unnecessary here, and this bundle
// deliberately carries no scripting entry point.
//
// Only the value namespace is provided; type references such as `Map<K, V>`
// still resolve to the global TypeScript declarations.
export const Map = globalThis.Map
export const Set = globalThis.Set
