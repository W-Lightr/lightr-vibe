# Execution plan

After approval and Trellis start:

1. Verify navigation consumers and supported test commands. Implement typed records, storage, date and template helpers. Test Sunday, month/year boundaries, leap day, empty ranges and literal placeholder-like input.
2. Wire /todo, day editing, calendar indicators and deferral. Reload and test invalid storage and write failure. Confirm /tasks still opens and no task session starts.
3. Add presets, custom template editing, range selection, preview, copy and export. Verify both themes, cancellation and export content.
4. Connect explicit polish. Spy on complete to verify zero calls on editing/preview, one on click, excluded dates absent, failure recovery and stale result rejection.
5. Run pnpm exec vue-tsc --noEmit, pnpm build and git diff --check. Exercise browser via pnpm dev and desktop via pnpm dev:tauri where available. Record any unverified paths.

Rollback by removing the menu and route integrations and feature module. Preserve local records. Do not change project task schemas or Agent approvals.