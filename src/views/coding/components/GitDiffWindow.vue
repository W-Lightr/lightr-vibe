<script setup lang="ts">
import '../monacoSetup'
import { useRestartGuard } from '../../../composables/useRestartGuard'
import MonacoEditor from 'monaco-editor-vue'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import {
  ArrowDown, ArrowUp, ArrowLeft, ArrowRight, ChevronsDownUp,
  Columns2, List, RefreshCw, Search, Space, WrapText, Save, Undo2,
} from 'lucide-vue-next'
import { comparison, listChanges, saveComparison, type Change } from '../../../services/gitChanges'
import { restoreHunk } from '../gitHunk'
import type { editor } from 'monaco-editor'
import { languageByPath } from '../../../utils/file'
import { defineDiffThemes, useGitDiff } from '../useGitDiff'
import WindowControls from './WindowControls.vue'
import { getAppWindow } from '../../../utils/window'
import AppSelect from '../../../components/AppSelect.vue'

const theme = ref('git-words')

function setIgnoreTrim(value: string | number): void {
  ignoreTrim.value = value === 'true'
}

function setTheme(value: string | number): void {
  theme.value = String(value)
}

const query = new URLSearchParams(location.search)
const root = query.get('root') ?? ''
const path = ref(query.get('path') ?? '')
const files = ref<Change[]>([])
const fileIndex = computed(() => files.value.findIndex(f => f.path === path.value))
const file = computed(() => files.value[fileIndex.value])
const contents = ref<[string, string]>()
const error = ref('')
const busy = ref(false)
const { split, collapse, wrap, whitespace, ignoreTrim, options, hunks, stats, index, jump, mount, reset, search, arrows, invalidate } = useGitDiff()
const baseline = ref<string>()
const history = ref<string[]>([])
const dirty = computed(() => contents.value?.[1] !== baseline.value)
useRestartGuard(() => dirty.value || busy.value)
const notice = ref('')

function restoreBlock(hunk: editor.ILineChange) {
  const current = contents.value
  if (busy.value || !current || !hunks.value?.includes(hunk)) return
  const replacement = restoreHunk(current[0], current[1], hunk)
  if (replacement === current[1]) return
  history.value.push(current[1])
  if (history.value.length > 20) history.value.shift()
  invalidate()
  current[1] = replacement
  notice.value = ''
}

function undo() {
  if (busy.value || !contents.value) return
  const previous = history.value.pop()
  if (previous === undefined) return
  invalidate()
  contents.value[1] = previous
  notice.value = ''
}

async function save() {
  if (busy.value || !dirty.value || baseline.value === undefined || !contents.value) return
  busy.value = true
  try {
    await saveComparison(root, path.value, baseline.value, contents.value[1])
    baseline.value = contents.value[1]
    history.value = []
    notice.value = '已保存到工作区'
  } catch (e) {
    notice.value = '保存失败：' + String(e)
  } finally {
    busy.value = false
  }
}
const kind = computed(() => {
  const status = file.value?.status.trim()
  if (status === '??' || status === 'A' || status === 'AM') return '新增文件'
  if (status === 'D') return '已删除'
  if (file.value?.previous) return '重命名'
  return ''
})

async function load(target: string, refresh = false) {
  if (busy.value) return
  if (dirty.value && !window.confirm('右侧有未保存的替换，放弃并重新加载？')) return
  busy.value = true
  baseline.value = undefined
  history.value = []
  notice.value = ''
  error.value = ''
  contents.value = undefined
  reset()
  path.value = target
  try {
    if (refresh) files.value = await listChanges(root)
    if (!file.value) {
      error.value = files.value.length ? '此文件已无变更，请选择其他文件' : '工作区没有变更'
      return
    }
    contents.value = await comparison(root, target)
    baseline.value = contents.value[1]
  } catch (e) {
    error.value = String(e)
  } finally {
    busy.value = false
  }
}

function moveFile(step: number) {
  const next = files.value[fileIndex.value + step]
  if (next) void load(next.path)
}

function keydown(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') void save()
  else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') undo()
  else if (event.key === 'F7') jump(index.value + (event.shiftKey ? -1 : 1))
  else if (event.key === 'F5') void load(path.value, true)
  else if (event.altKey && event.key === 'ArrowLeft') moveFile(-1)
  else if (event.altKey && event.key === 'ArrowRight') moveFile(1)
  else return
  event.preventDefault()
  event.stopPropagation()
}

let unlistenClose: (() => void) | undefined
onMounted(async () => {
  window.addEventListener('keydown', keydown, true)
  void load(path.value, true)
  unlistenClose = await getAppWindow()?.onCloseRequested(event => {
    if (dirty.value && (busy.value || !window.confirm('放弃右侧未保存的替换并关闭？'))) event.preventDefault()
  })
})
onUnmounted(() => {
  window.removeEventListener('keydown', keydown, true)
  unlistenClose?.()
  reset()
})
</script>

<template>
  <main class="diff flex h-full flex-col text-xs">
    <nav class="flex shrink-0 items-start border-b border-[#d8dee6] pl-2" data-drag-region>
      <div class="tools flex min-w-0 flex-wrap items-center gap-0.5 py-1">
        <button title="上一处差异 (Shift+F7)" :disabled="!hunks?.length" @click="jump(index - 1)"><ArrowUp /></button>
        <button title="下一处差异 (F7)" :disabled="!hunks?.length" @click="jump(index + 1)"><ArrowDown /></button>
        <button title="上一个文件 (Alt+←)" :disabled="busy || fileIndex <= 0" @click="moveFile(-1)"><ArrowLeft /></button>
        <AppSelect
          size="sm"
          :model-value="path"
          :trigger-label="`${fileIndex + 1}/${files.length} 个文件`"
          :options="files.map(f => ({ label: `${f.status.trim()} · ${f.path}`, value: f.path }))"
          :disabled="busy"
          aria-label="切换变更文件"
          @update:model-value="(value: string | number) => load(String(value))"
        />
        <button title="下一个文件 (Alt+→)" :disabled="busy || fileIndex + 1 >= files.length" @click="moveFile(1)"><ArrowRight /></button>
        <i />
        <button title="并排对比" :aria-pressed="split" @click="split = true"><Columns2 /></button>
        <button title="行内对比" :aria-pressed="!split" @click="split = false"><List /></button>
        <i />
        <AppSelect
          size="sm"
          :model-value="String(ignoreTrim)"
          :options="[{ label: '不忽略', value: 'false' }, { label: '忽略首尾空白', value: 'true' }]"
          aria-label="空白处理"
          @update:model-value="setIgnoreTrim"
        />
        <AppSelect
          size="sm"
          :model-value="theme"
          :options="[{ label: '高亮单词', value: 'git-words' }, { label: '高亮行', value: 'git-lines' }]"
          aria-label="差异高亮"
          @update:model-value="setTheme"
        />
        <button title="折叠未更改区域" :aria-pressed="collapse" @click="collapse = !collapse"><ChevronsDownUp /></button>
        <button title="显示空格与制表符" :aria-pressed="whitespace" @click="whitespace = !whitespace"><Space /></button>
        <button title="自动换行" :aria-pressed="wrap" @click="wrap = !wrap"><WrapText /></button>
        <i />
        <button title="重新加载变更 (F5)" :disabled="busy" @click="load(path, true)"><RefreshCw :class="{ 'animate-spin': busy }" /></button>
        <button title="撤销替换 (Ctrl+Z)" :disabled="busy || !history.length" @click="undo"><Undo2 /></button>
        <button title="保存右侧到工作区 (Ctrl+S)" :disabled="busy || !dirty" @click="save"><Save /></button>
        <button title="搜索当前版本 (Ctrl+F)" :disabled="!contents" @click="search"><Search /></button>
      </div>
      <div class="flex min-h-8 min-w-12 flex-1 items-center justify-end gap-3 whitespace-nowrap px-2">
        <span v-if="kind" class="hidden text-sky-800 lg:inline">{{ kind }}</span>
        <span v-if="hunks?.length" class="hidden tabular-nums lg:inline">
          <span class="text-green-700">+{{ stats.added }}</span>
          <span class="ml-2 text-red-700">−{{ stats.removed }}</span>
        </span>
        <span v-if="hunks" class="hidden tabular-nums md:inline" title="F7 下一处 · Shift+F7 上一处">
          {{ hunks.length ? (index + 1) + '/' + hunks.length + ' 处差异' : '无文本差异' }}
        </span>
      </div>
      <WindowControls class="controls" />
    </nav>
    <header class="grid grid-cols-2 divide-x divide-[#d8dee6] border-b border-[#d8dee6]" data-drag-region>
      <div v-for="(label, side) in ['HEAD', dirty ? '当前版本 · 未保存' : '当前版本']" :key="side" class="flex h-6 items-center gap-2 px-3">
        <span class="shrink-0 text-[#334155]">{{ label }}</span>
        <span class="truncate" :title="side ? path : file?.previous || path">{{ side ? path : file?.previous || path }}</span>
        <span v-if="contents?.[side]" class="rounded bg-[#e4efff] px-1 font-mono text-[11px] text-sky-800">{{ contents[side].includes('\r\n') ? 'CRLF' : 'LF' }}</span>
      </div>
    </header>
    <p v-if="notice" class="bg-slate-100 px-3 py-1">{{ notice }}</p>
    <div v-if="contents" class="relative min-h-0 flex-1 overflow-hidden">
      <MonacoEditor :model-value="contents[1]" diff-editor :original="contents[0]" :language="languageByPath(path)"
        :theme="theme" height="100%" width="100%" :options="options" @before-mount="defineDiffThemes" @mount="mount" />
      <template v-if="split">
        <div v-for="a in arrows" :key="a.hunk.originalStartLineNumber + ':' + a.hunk.modifiedStartLineNumber"
          class="block-actions" :style="{ top: a.top + 'px', left: a.left + 'px' }">
          <button title="从 HEAD 恢复此处，保存后写入工作区" :disabled="busy" @click="restoreBlock(a.hunk)"><ArrowRight /></button>
        </div>
      </template>
    </div>
    <p v-else class="m-auto text-slate-600">{{ error || '正在读取对比内容…' }}</p>
  </main>
</template>

<style scoped>
.block-actions {
  position: absolute;
  z-index: 5;
  display: flex;
  transform: translateX(-50%);
  background: white;
  border: 1px solid #b7c9e2;
  border-radius: 4px;
  color: #1856ad;
}
.block-actions button { padding: 2px; cursor: pointer; }
.block-actions button:hover { color: white; background: #215bab; }
.block-actions svg { width: 15px; height: 15px; }
.diff { color-scheme: light; color: #334155; background: #fff; }
.tools button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 23px;
  height: 24px;
  border-radius: 4px;
  cursor: pointer;
}
.tools > select {
  background: #ffffff;
  border: 1px solid #cbd5e1;
  border-radius: 4px;
  padding: 1px 4px;
  margin-right: 2px;
  cursor: pointer;
}
.tools button:enabled:hover, .controls :deep(button:not(:last-child):hover) { background: #e5eaf1; }
.diff nav { background: #f7f8fa; }
.tools button[aria-pressed="true"] { color: white; background: #214eaa; }
.tools button:disabled { opacity: .35; cursor: default; }
.tools svg { width: 15px; height: 15px; }
.tools i { height: 16px; border-left: 1px solid #d8dee6; margin: 0 3px; }
.tools label:focus-within { outline: 1px solid #579fff; }
</style>
