# Design

One feature slice shares a dated record model and report preview. Keep it independent from project WorkTask and ACP execution.

- Add a lazy /todo entry alongside /tasks in src/router/index.ts and WorkbenchMenu. Use WorkspaceShell and the existing appearance tokens. Derive both SVG rings from calendar cells. Reuse TodoList for today and the selected day. Switch to reports without losing the selected day.
- Keep records in a Pinia setup store behind a versioned local repository following src/services/officeDrafts.ts. Use a dedicated key, validate on read, preserve malformed data, and report failed writes without discarding edits. No existing data migration. Reverting the route leaves the key untouched.
- Day records use local YYYY-MM-DD keys, notes, blockers, plans and items with stable ID, text and status. Move an unfinished item to defer it. Preserve completed items on their recorded day. Reports reflect current records, not a history of edits.
- Pure functions compute inclusive local ranges, group records chronologically and substitute allowlisted placeholders in one pass. No expression evaluation or HTML injection. Store named custom templates separately from immutable presets within the same versioned data.
- Generate preview locally. On explicit polish only, pass a fixed instruction and the visible draft to lightrAgentService.complete (src/services/lightrAgentService.ts:38, src-tauri/src/lightr_agent.rs:1066). No session, tools, raw store or history. Invalidate late responses when inputs change. Show AI output separately. Copy the chosen text or use saveBlob from src/services/fileSave.ts for UTF-8 Markdown.
