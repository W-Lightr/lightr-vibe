# Todo work log

## Goal
Turn personal daily work into a reusable report without retyping it or requiring a configured model.

## Background
The existing project board launches Agent sessions (src/views/tasks/TasksView.vue:263). Personal work needs an independent entry. The user selected local generation with optional AI polishing.

## Requirements
- R1. Keep today's todos on the right and show a separate list for any other selected date. Create, edit, delete, start, complete, reopen or defer dated personal todos. Save locally. Show monthly and daily completion rings below the calendar. Remove the separate note inputs and preserve existing notes, blockers and plans for reports.
- R2. Offer daily, current week (local Monday through Sunday), monthly and inclusive custom date ranges. Group completed, active and pending work, notes, blockers and plans with dates.
- R3. Provide daily, weekly and monthly Markdown presets plus named custom templates with insertable date and section placeholders, preview, edit and delete. Allow copy and Markdown export.
- R4. Default to local generation. Make clear that clicking AI polish sends the displayed draft to the configured model. Preserve the original and allow choosing either result.

## Acceptance
- AC1 (R1). After restart, completion state persists and a deferred item appears once on the destination date. Personal edits never launch a project task. The rings and status counts follow the selected month and day. Empty periods display an empty state.
- AC2 (R2). A cross-year week includes both endpoints and excludes neighboring dates. Same-day ranges work. Reversed ranges show an error and empty ranges explain why no report is available.
- AC3 (R3). A saved template survives reopening. Only requested sections appear in the chosen order. Copied and exported text match the selected preview.
- AC4 (R4). Preview and export work offline. No AI request occurs before explicit action. The request excludes hidden sections and unrelated records. Missing configuration, timeout or failure leaves the local draft usable.

## Out of scope
Project task imports, Git mining, cloud sync, scheduled delivery and automatic AI calls.
