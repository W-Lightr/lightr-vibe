# AI Word editing and academic typography

## Goal
Make the ribbon accurately describe the selection, generate consistently formatted Chinese papers, and offer common AI edits directly on selected text.

## Background
The current ribbon reads explicit textStyle marks only (WordRibbon.vue:166). The selection bubble repeats font information (WordSelectionBubble.vue:117) and OfficeAiPanel.vue:297 already handles custom requests. The agreed preset is a general preference, with no claim of compliance with any particular school.

## Requirements
- R1. Show effective family and size on caret and selection changes, including inherited defaults, headings and explicit formatting. Display Chinese size labels for known point values. Indicate mixed values independently.
- R2. Apply the agreed preset to newly AI-generated Word content. Center the document title in SimHei 22 pt. Use SimHei 16, 14 and 12 pt for headings 1–3. Justify body text with SimSun 12 pt, Times New Roman 12 pt for Latin letters and digits, 1.5 line spacing and a two-character first-line indent. Keep academic formatting in DOCX export and saved drafts.
- R3. Remove family and size labels from the floating selection toolbar. Keep custom AI editing. Add expand, polish, shorten and proofread. Offer academic rewrite, continuation and translation under More. Reuse existing agent availability, busy, undo and error handling.

## Acceptance
- AC1. Selecting plain text never leaves both controls as placeholders. A same-size, mixed-family selection keeps its size. Changing or clearing formatting refreshes the ribbon immediately.
- AC2. A generated fixture with title, three heading levels, Chinese and Latin body text, numbers and a list retains the preset on reopening and in DOCX. The body indent affects only the first line. Headings, list items, code and tables do not inherit body indentation.
- AC3. Each quick action targets the captured selection in the correct document, preserves surrounding text and permits undo. Translation allows a target language. Custom instructions still work. No request is sent on selection alone.
- AC4. Opening, importing or undoing changes does not automatically restyle existing documents. Local edits preserve unrelated content and formatting.

## Out of scope
Institution-specific templates, bulk migration and new model providers.

## Office file handling

- Place export in the File menu of each editor and remove duplicate ribbon buttons.
- Open Word, Excel and PowerPoint files in the corresponding editor without launching external applications. Allow simplified layouts for legacy formats, templates and macro-enabled files. Never execute macros.
- Keep existing tabs and source files intact on import or failure.
