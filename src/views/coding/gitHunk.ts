import type { editor } from 'monaco-editor'

// Monaco represents an empty range as (anchor, 0), including (0, 0) at BOF.
function range(start: number, end: number): [number, number] {
  return end === 0 ? [start, 0] : [start - 1, end - start + 1]
}

export function restoreHunk(original: string, modified: string, h: editor.ILineChange) {
  const [from, count] = range(h.originalStartLineNumber, h.originalEndLineNumber)
  const [at, remove] = range(h.modifiedStartLineNumber, h.modifiedEndLineNumber)
  const eol = modified.match(/\r\n|\n|\r/)?.[0] ?? original.match(/\r\n|\n|\r/)?.[0] ?? '\n'
  const lines = (s: string) => s.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)
  const before = lines(modified)
  const insert = lines(original).slice(from, from + count)
  const bom = modified.startsWith('\uFEFF') ? '\uFEFF' : ''
  const separators = modified.match(/\r\n|\n|\r/g) ?? []
  const result = before.slice(0, at).concat(insert, before.slice(at + remove))
  return bom + result.map((line, i) => {
    if (i === result.length - 1) return line
    if (i >= at && i < at + insert.length) return line + eol
    const oldIndex = i < at ? i : i - insert.length + remove
    return line + (separators[oldIndex] ?? eol)
  }).join('')
}
