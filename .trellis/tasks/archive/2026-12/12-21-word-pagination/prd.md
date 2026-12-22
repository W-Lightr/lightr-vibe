Preserve DOCX table grid widths and manual breaks. Verify long tables, oversized text rows, following paragraphs and zoom in Edge without mutating editor content.
Check a cover, a 17-entry contents page with dot leaders and a body page. Test explicit breaks before, inside and after text, preserve XML paragraph alignment and avoid duplicate page starts.

## Verification
A local DOCX with empty pPrDefault and a later style using pageBreakBefore reproduced 104 pages. With the corrected parser and layout it renders as 13 pages in Edge. All 17 heading pages match the source TOC at 70%, 100%, and 125%. Used the original margins, Rust inspect_bytes and the editor import/annotation path. No sample file or screenshot in the repository.
The OOXML module tests ran in a standalone harness (44 passed, 3 ignored). Browser regression: node tests/wordPaginationBrowser.mjs <vite-port>. Type check: vue-tsc --noEmit.
Enter regression: keep mapped pagination decorations until remeasurement. Edge reproduced a scroll jump from 9104 to 2414 before the fix. After the fix the late-page Enter test passed and scroll offsets stayed unchanged at 80%, 100% and 125% on a 13-page sample.
