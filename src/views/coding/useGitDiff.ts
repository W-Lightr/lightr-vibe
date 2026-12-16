import { computed, ref, shallowRef } from 'vue'
import type { editor } from 'monaco-editor'
import type { Monaco, MonacoDiffEditorOptions, MonacoEditorInstance } from 'monaco-editor-vue'

export function defineDiffThemes(monaco: Monaco) {
  for (const words of [true, false]) {
    monaco.editor.defineTheme(words ? 'git-words' : 'git-lines', {
      base: 'vs',
      inherit: true,
      rules: [
        { token: 'keyword', foreground: '0033B3' },
        { token: 'string', foreground: '067D17' },
        { token: 'comment', foreground: '687482' },
      ],
      colors: {
        'editor.background': '#FFFFFF',
        'editor.foreground': '#24292F',
        'editorGutter.background': '#FFFFFF',
        'editorLineNumber.foreground': '#687482',
        'editor.lineHighlightBackground': '#F3F6FA',
        'editor.lineHighlightBorder': '#00000000',
        'diffEditor.border': '#d8dee6',
        'diffEditor.diagonalFill': '#DCE2EA',
        'diffEditor.insertedLineBackground': '#52C87838',
        'diffEditor.removedLineBackground': '#FF797938',
        'diffEditor.insertedTextBackground': words ? '#36B85A55' : '#00000000',
        'diffEditor.removedTextBackground': words ? '#F0444455' : '#00000000',
      },
    })
  }
}

export function useGitDiff() {
  const split = ref(true)
  const collapse = ref(true)
  const wrap = ref(false)
  const whitespace = ref(false)
  const ignoreTrim = ref(false)
  const options = computed<MonacoDiffEditorOptions>(() => ({
    automaticLayout: true,
    readOnly: true,
    renderMarginRevertIcon: false,
    renderSideBySide: split.value,
    useInlineViewWhenSpaceIsLimited: false,
    ignoreTrimWhitespace: ignoreTrim.value,
    hideUnchangedRegions: { enabled: collapse.value, contextLineCount: 3 },
    diffWordWrap: wrap.value ? 'on' : 'off',
    wordWrap: wrap.value ? 'on' : 'off',
    renderWhitespace: whitespace.value ? 'all' : 'selection',
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    fontSize: 13,
    lineHeight: 22,
    renderIndicators: false,
    lineNumbersMinChars: 3,
    scrollbar: { verticalScrollbarSize: 9, horizontalScrollbarSize: 9 },
  }))

  let diff: editor.IStandaloneDiffEditor | undefined
  const hunks = shallowRef<editor.ILineChange[] | null>(null)
  const arrows = shallowRef<{ top: number; left: number; hunk: editor.ILineChange }[]>([])
  let frame = 0
  function layoutArrows() {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      if (!diff || !split.value || !hunks.value) {
        arrows.value = []
        return
      }
      const original = diff.getOriginalEditor()
      const modified = diff.getModifiedEditor()
      const { width, height } = original.getLayoutInfo()
      const visible: typeof arrows.value = []
      for (const hunk of hunks.value) {
        const deletion = !hunk.modifiedEndLineNumber
        const pane = deletion ? original : modified
        const line = deletion ? hunk.originalStartLineNumber : hunk.modifiedStartLineNumber
        const top = pane.getTopForLineNumber(line) - pane.getScrollTop()
        if (top >= height) break
        if (top >= 0) visible.push({ top, left: width, hunk })
      }
      arrows.value = visible
    })
  }

  function invalidate() {
    hunks.value = null
    arrows.value = []
  }
  const index = ref(0)
  const stats = computed(() => {
    let added = 0
    let removed = 0
    for (const h of hunks.value ?? []) {
      if (h.modifiedEndLineNumber) added += h.modifiedEndLineNumber - h.modifiedStartLineNumber + 1
      if (h.originalEndLineNumber) removed += h.originalEndLineNumber - h.originalStartLineNumber + 1
    }
    return { added, removed }
  })

  function jump(target: number) {
    const list = hunks.value
    if (!diff || !list?.length) return
    index.value = (target + list.length) % list.length
    const h = list[index.value]
    // A deletion has no modified range. Its anchor can be line zero.
    const pane = diff.getModifiedEditor()
    const lineNumber = Math.max(1, h.modifiedStartLineNumber)
    pane.setPosition({ lineNumber, column: 1 })
    pane.revealLineInCenter(lineNumber)
    pane.focus()
  }

  function mount(instance: MonacoEditorInstance) {
    if (!('getLineChanges' in instance)) return
    diff = instance
    const update = () => {
      if (diff !== instance) return
      const first = !hunks.value?.length
      hunks.value = instance.getLineChanges()
      index.value = Math.min(index.value, Math.max(0, (hunks.value?.length ?? 0) - 1))
      if (first && hunks.value?.length) jump(0)
      layoutArrows()
    }
    for (const pane of [instance.getOriginalEditor(), instance.getModifiedEditor()]) {
      pane.onDidScrollChange(layoutArrows)
      pane.onDidLayoutChange(layoutArrows)
      pane.onDidChangeViewZones(layoutArrows)
      pane.onDidContentSizeChange(layoutArrows)
    }
    instance.onDidUpdateDiff(update)
    instance.getModifiedEditor().onDidChangeCursorPosition(({ position }) => {
      const list = hunks.value
      if (!list) return
      const next = list.findIndex(h => Math.max(1, h.modifiedStartLineNumber) > position.lineNumber)
      index.value = next < 0 ? Math.max(0, list.length - 1) : Math.max(0, next - 1)
    })
    update()
  }

  function reset() {
    cancelAnimationFrame(frame)
    diff = undefined
    invalidate()
    index.value = 0
  }

  function search() {
    const pane = diff?.getModifiedEditor()
    pane?.focus()
    void pane?.getAction('actions.find')?.run()
  }

  return { split, collapse, wrap, whitespace, ignoreTrim, options, hunks, stats, index, jump, mount, reset, search, arrows, invalidate }
}
