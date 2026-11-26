# Vendored Playwright aria snapshot code

- Upstream: [microsoft/playwright](https://github.com/microsoft/playwright)
- npm package: `playwright-core@1.52.0`
- Upstream tag: `v1.52.0`
- License: Apache-2.0 (see `LICENSE` and `NOTICE` in this directory)

## Why 1.52.0

`1.50.0` can render an aria tree but cannot emit stable element refs. `1.52.0`
introduced `generateAriaTree(root, generation)` plus
`renderAriaTree(snapshot, { ref: true })`, which emits `[ref=s<generation>e<id>]`.
The Lightr agent needs those refs so a later element capture can resolve the
same node without a second selector language.

`mode: 'ai'` in the task design is conceptual: 1.52.0 exposes the same behavior
through the `ref` option rather than a `mode` value.

The npm tarball only ships `lib/generated/injectedScriptSource.js`, a bundled
string, so the canonical TypeScript sources cannot be copied from
`node_modules` file-by-file. They are taken from the matching git tag and
copied byte-for-byte (license headers included).

## File map

| Local path | Upstream source path |
|---|---|
| `injected/ariaSnapshot.ts` | `packages/injected/src/ariaSnapshot.ts` |
| `injected/yaml.ts` | `packages/injected/src/yaml.ts` |
| `injected/roleUtils.ts` | `packages/injected/src/roleUtils.ts` |
| `injected/domUtils.ts` | `packages/injected/src/domUtils.ts` |
| `utils/isomorphic/stringUtils.ts` | `packages/playwright-core/src/utils/isomorphic/stringUtils.ts` |
| `utils/isomorphic/ariaSnapshot.ts` | `packages/playwright-core/src/utils/isomorphic/ariaSnapshot.ts` |
| `LICENSE` | repository root `LICENSE` at `v1.52.0` |
| `NOTICE` | repository root `NOTICE` at `v1.52.0` |

`utils/isomorphic/ariaSnapshot.ts` is the YAML parser. It is not bundled; it is
kept because the generator imports its types (type-only) and editors resolve it.

## Local changes

- `utils/isomorphic/builtins.ts` is **not upstream**. It is a minimal local
  replacement that exports only `Map` and `Set`, which are the only symbols the
  vendored modules import. Upstream's version also captures `eval` and timer
  globals; the isolated world does not need that hardening, and this bundle must
  not carry a scripting entry point.
- Every other file is copied byte-for-byte, including the license header and the
  upstream import specifiers. `@isomorphic/*` is resolved by
  `browser-agent/tsconfig.json` `paths`; no vendored source was edited.
- The build never accesses the network.

## Update steps

1. Pick a new `playwright-core` version and its matching git tag.
2. Download each file listed above from
   `https://raw.githubusercontent.com/microsoft/playwright/<tag>/packages/<path>`
   and overwrite the local copy.
3. Re-check imports. If upstream adds or removes symbols from
   `@isomorphic/builtins`, adjust the local replacement and `tsconfig.json`
   `paths`.
4. Recompute SHA-256 for every file and replace the manifest below.
5. Run `pnpm browser:agent`, `pnpm browser:agent:check`,
   `pnpm browser:agent:probe`, and update the version notes in this file.

`build.mjs` refuses to build when any hash below disagrees with the file on
disk.

<!-- vendor-sha256:begin -->
injected/ariaSnapshot.ts d2052d7b30f30f759654ff836a05d9ced9b1ec6c43227e0bf9c85fe508a3ab63
injected/domUtils.ts dbce676a330b45a9e05c2955c99f26013fd1238fbfb2a852d8aacb9e93dfc53e
injected/roleUtils.ts 2f6f73bde40f3176bb333615192ed0dd47d0ef0f970f9add3a647982dcdf6f70
injected/yaml.ts 805b5de857749599fcf979b1e00b35ad89beb807c189e163fd264a891110dd29
utils/isomorphic/ariaSnapshot.ts bdad503193270e5ec8d525cf3128874505ea6cdb4d48bc5df724fbb0e0b02eef
utils/isomorphic/builtins.ts bfe065c52efc36ac243e725788bff013b6bc9f8a290d4fe9da8fd1e0bab05d34
utils/isomorphic/stringUtils.ts 5b7374d628bb0a485b195f45bbe3cd555fc169bc431d0b5f0c24ed7fdec23805
LICENSE 45873d00a0dd243596deb4aa23b2493b3d1f0671921bf2538ea431d7380220eb
NOTICE 6d602191187b35b9b01d2cffa01c8469c2c8d9de8a96f1bf868e0f264f51c81d
<!-- vendor-sha256:end -->
