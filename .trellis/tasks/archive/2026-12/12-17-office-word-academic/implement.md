# Implementation order

The file handling extension covers the shared File menu, workspace import routing, local text extraction and native editor adapters. Validate with tests/officeFilesBrowser.mjs and the sheet and slide import tests.

After plan approval and task start:

1. Inspect Office writer, snapshot, export, undo and font picker paths. Establish fixtures for inherited, explicit, mixed and cleared marks, heading styles and partial selections.
2. Implement effective ribbon resolution and Chinese point labels. Test selection changes and caret navigation.
3. Add the generation preset, separate first-line attribute, serialization and DOCX mapping. Verify generated blocks and unmodified imports, selection edits and undo.
4. Replace bubble labels with actions. Test desktop agent guards, cancellation, stale edits, multi-block selection and narrow-window positioning.
5. Run pnpm exec vue-tsc --noEmit, pnpm build, focused Node tests and git diff --check. If Rust changes, run cargo test --manifest-path src-tauri/Cargo.toml office. Exercise browser UI, inspect DOCX XML and verify desktop integration where available. Record unverified paths.
