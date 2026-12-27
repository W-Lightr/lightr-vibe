<script setup lang="ts">
import { defineAsyncComponent, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue'
import { FileText, House, Plus, Presentation, Save, Table2, X } from 'lucide-vue-next'
import { NDropdown, useDialog, useMessage } from 'naive-ui'
import WorkbenchMenu from '../../components/WorkbenchMenu.vue'
import WindowControls from '../coding/components/WindowControls.vue'
import OfficeSidebar from './components/OfficeSidebar.vue'
import OfficeHome from './components/OfficeHome.vue'
import WordEditor from './components/WordEditor.vue'
import { useOfficeNavigation } from '../../composables/useOfficeNavigation'
import { useRestartGuard } from '../../composables/useRestartGuard'
import { openOfficeFile, type ImportedOfficeFile } from '../../services/openOfficeFile'
import { filePathKey, touchRecent, isListed, officeRecentEntries, OFFICE_KIND_TITLES } from '../../services/officeRecent'
import { createId } from '../../utils/id'
import { getAppWindow } from '../../utils/window'
import { discardOfficeDraft, officeDraftKey, readOfficeDraft, readWordDraft, slideCreationKey } from '../../services/officeDrafts'
import { flushSlideCache, readSlideCache } from '../../services/slideCache'
import { isOfficeAgentBusy } from '../../composables/useOfficeAgent'
import type { OfficeDocDraft, OfficeMode } from '../../types/office'

const SheetEditor = defineAsyncComponent(() => import('./components/SheetEditor.vue'))
const SlideEditor = defineAsyncComponent(() => import('./components/SlideEditor.vue'))
const message = useMessage()
const dialog = useDialog()
interface EditorActions { saveNow: () => boolean | Promise<boolean>; hasChanges?: () => boolean; flushDraft?: () => Promise<boolean> }
const editors = new Map<string, EditorActions>()
function register(id: string, editor: unknown) {
  if (editor && typeof editor === 'object' && 'saveNow' in editor && typeof editor.saveNow === 'function') {
    editors.set(id, editor as EditorActions)
  } else editors.delete(id)
}
function save(id: string) {
  const editor = editors.get(id)
  if (!editor) message.info('编辑器正在加载，请稍后保存')
  return editor?.saveNow() ?? false
}
const filter = ref<'recent' | 'starred'>('recent')
interface Tab { id: string; kind: OfficeMode; title: string; path?: string; imported?: ImportedOfficeFile; draft?: OfficeDocDraft }
const created = new Set<string>()
const tabs = ref<Tab[]>([])
const active = ref('')
const strip = ref<HTMLElement>()
const icons = { doc: FileText, sheet: Table2, slide: Presentation }
const options = [
  { key: 'doc', label: '新建文档' }, { key: 'sheet', label: '新建表格' },
  { key: 'slide', label: '新建演示' }, { key: 'import', label: '打开本地文件…' },
]

function select(id: string) {
  active.value = id
  void nextTick(() => strip.value?.querySelector('.selected')?.scrollIntoView({ inline: 'nearest', block: 'nearest' }))
}

async function openDocument(kind: OfficeMode, id: string, imported?: ImportedOfficeFile, title?: string) {
  if (!tabs.value.some(tab => tab.id === id)) {
    const entry = officeRecentEntries.value.find(item => item.id === id)
    if (entry?.path && !imported) return importFile(entry.path)
    let draft: OfficeDocDraft | undefined
    if (entry && !imported && kind === 'doc') {
      try {
        draft = readWordDraft(id)
      } catch {
        message.error('无法读取文档草稿，请重新打开原文件')
        return
      }
    }
    if (!entry && !imported) created.add(id)
    tabs.value.push({ kind, id, imported, draft, path: entry?.path, title: entry?.title || imported?.title || title || OFFICE_KIND_TITLES[kind] })
  }
  select(id)
}

useOfficeNavigation(id => {
  const entry = tabs.value.find(tab => tab.id === id) ?? officeRecentEntries.value.find(item => item.id === id)
  if (entry) openDocument(entry.kind, id)
  else message.warning('最近记录已失效，请从文档首页重新打开')
})

function createDocument(kind: OfficeMode) {
  const base = OFFICE_KIND_TITLES[kind]
  const names = new Set([...tabs.value, ...officeRecentEntries.value].map(item => item.title))
  let title = base
  for (let n = 2; names.has(title); n++) title = `${base} ${n}`
  openDocument(kind, createId(kind), undefined, title)
}

let opening = false
async function importFile(path?: string) {
  if (opening) return
  opening = true
  try {
    const loaded = await openOfficeFile(path)
    if (!loaded) return
    filter.value = 'recent'
    const key = loaded.path && filePathKey(loaded.path)
    const existing = key && (tabs.value.find(tab => tab.path && filePathKey(tab.path) === key)
      ?? officeRecentEntries.value.find(entry => entry.path && filePathKey(entry.path) === key))
    const id = existing ? existing.id : createId(loaded.kind)
    if (loaded.path && !touchRecent(loaded.kind, loaded.title, id, true, loaded.path)) {
      message.warning('文件已打开，但无法记录文件路径')
    }
    await openDocument(loaded.kind, id, loaded)
    if (loaded.kind !== 'doc' && loaded.data.skipped?.length) {
      message.warning('已导入，以下内容可能简化或跳过：' + loaded.data.skipped.join('、'))
    }
  } catch (error) {
    message.error((path ? '无法打开原文件，请检查路径或权限：' : '打开失败：') + (error instanceof Error ? error.message : String(error)))
  } finally {
    opening = false
  }
}

function busy(tab: Tab) {
  return isOfficeAgentBusy(`office-${tab.kind}-${tab.id}`)
}

function needsSave(tab: Tab) {
  if (tab.imported) return !!editors.get(tab.id)?.hasChanges?.()
  return created.has(tab.id) && !isListed(tab.id) && !!(editors.get(tab.id)?.hasChanges?.() || readOfficeDraft(tab.kind, tab.id))
}

function slideCacheKeys(tab: Tab): string[] {
  return tab.kind === 'slide' ? [officeDraftKey('slide', tab.id), slideCreationKey('office-slide-' + tab.id)] : []
}

async function waitSlideCaches(tabs: Tab[]): Promise<boolean> {
  try {
    await Promise.all(tabs.flatMap(tab => slideCacheKeys(tab).map(key => flushSlideCache(key))))
    return true
  } catch (error) {
    message.error('幻灯片缓存保存失败：' + (error instanceof Error ? error.message : String(error)))
    return false
  }
}

async function needsSaveAsync(tab: Tab): Promise<boolean> {
  if (needsSave(tab)) return true
  if (tab.imported || tab.kind !== 'slide' || !created.has(tab.id) || isListed(tab.id)) return false
  try {
    return (await readSlideCache(officeDraftKey('slide', tab.id))) !== null
  } catch {
    return true
  }
}

async function discardDrafts(tabs: Tab[]): Promise<boolean> {
  try {
    await Promise.all(tabs.filter(tab => !tab.imported).map(tab => discardOfficeDraft(tab.kind, tab.id)))
    return true
  } catch (error) {
    message.error('清理草稿失败：' + (error instanceof Error ? error.message : String(error)))
    return false
  }
}

let unlistenClose: (() => void) | undefined
let prompting = false
useRestartGuard(() => opening || prompting || tabs.value.some(tab =>
  busy(tab) || !editors.has(tab.id) || needsSave(tab) || editors.get(tab.id)?.hasChanges?.(),
))
onMounted(async () => {
  const win = getAppWindow()
  if (win?.label !== 'office-window') return
  let closing = false
  const finishClose = () => {
    closing = true
    return win.close().catch(error => {
      closing = false
      throw error
    })
  }
  unlistenClose = await win.onCloseRequested(async event => {
    if (closing) return
    const pending = tabs.value.filter(tab => !tab.imported && isListed(tab.id) && editors.get(tab.id)?.hasChanges?.() && editors.get(tab.id)?.flushDraft)
    const slideTabs = tabs.value.filter(tab => tab.kind === 'slide')
    if (!tabs.value.some(needsSave) && !pending.length && !slideTabs.length) return
    event.preventDefault()
    if (prompting) return
    prompting = true
    for (const tab of pending) {
      if (!await editors.get(tab.id)?.flushDraft?.()) {
        prompting = false
        message.error('文档保存失败，请先导出文件')
        return
      }
    }
    if (slideTabs.length && !await waitSlideCaches(slideTabs)) {
      prompting = false
      return
    }
    const drafts: Tab[] = []
    for (const tab of tabs.value) if (await needsSaveAsync(tab)) drafts.push(tab)
    if (!drafts.length) {
      prompting = false
      await finishClose()
      return
    }
    dialog.warning({
      title: `有 ${drafts.length} 个文件尚未保存`, content: '要保存修改吗？本地文件将弹出另存为窗口。',
      positiveText: '全部保存并关闭', negativeText: '不保存',
      onPositiveClick: async () => {
        for (const tab of drafts) if (!await save(tab.id)) return false
        for (const tab of drafts) {
          const editor = editors.get(tab.id)
          if (editor?.flushDraft && editor.hasChanges?.() && !await editor.flushDraft()) {
            message.error('文档保存失败，请先导出文件')
            return false
          }
        }
        if (!await waitSlideCaches(tabs.value)) return false
        await finishClose()
      },
      onNegativeClick: async () => {
        for (const tab of drafts) {
          if (!tab.imported && tab.kind === 'slide') {
            await editors.get(tab.id)?.flushDraft?.().catch(() => false)
          }
        }
        for (const tab of drafts) {
          const index = tabs.value.indexOf(tab)
          if (index !== -1) tabs.value.splice(index, 1)
        }
        await nextTick()
        if (!await discardDrafts(drafts)) return false
        await finishClose()
      },
      onAfterLeave: () => { prompting = false },
    })
  })
})
onUnmounted(() => unlistenClose?.())

async function closeTab(tab: Tab) {
  if (busy(tab)) return message.info('请先停止此标签的 AI 任务，或等待任务完成')
  async function close(discard = false): Promise<boolean> {
    const index = tabs.value.indexOf(tab)
    if (index < 0) return true
    if (discard && !tab.imported && tab.kind === 'slide') {
      await editors.get(tab.id)?.flushDraft?.().catch(() => false)
    }
    created.delete(tab.id)
    tabs.value.splice(index, 1)
    if (active.value === tab.id) select((tabs.value[index] ?? tabs.value[index - 1])?.id ?? '')
    await nextTick()
    return discard ? discardDrafts([tab]) : waitSlideCaches([tab])
  }
  if (needsSave(tab)) {
    dialog.warning({
      title: `保存「${tab.title}」？`, content: tab.imported ? '另存为可保留修改，最近使用仍指向原文件。' : '保存后可从最近使用中重新打开。',
      positiveText: '保存并关闭', negativeText: '不保存',
      onPositiveClick: async () => {
        if (!await save(tab.id)) return false
        const editor = editors.get(tab.id)
        if (editor?.flushDraft && editor.hasChanges?.() && !await editor.flushDraft()) {
          message.error('文档保存失败，请先导出文件')
          return false
        }
        return await close()
      },
      onNegativeClick: () => close(true),
    })
  } else {
    const editor = editors.get(tab.id)
    if (editor?.flushDraft && editor.hasChanges?.() && !await editor.flushDraft()) {
      message.error('文档保存失败，请先导出文件')
      return
    }
    await close()
  }
}

function shortcut(event: KeyboardEvent) {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.defaultPrevented) return
  const index = tabs.value.findIndex(tab => tab.id === active.value)
  if (event.key.toLowerCase() === 'n') createDocument('doc')
  else if (event.key.toLowerCase() === 'o') void importFile()
  else if (event.key.toLowerCase() === 's' && index >= 0) save(active.value)
  else if (event.key.toLowerCase() === 'w' && index >= 0) closeTab(tabs.value[index]!)
  else if (event.key === 'Tab' && tabs.value.length) {
    const offset = event.shiftKey ? -1 : 1
    select(tabs.value[(Math.max(index, 0) + offset + tabs.value.length) % tabs.value.length]!.id)
  } else return
  event.preventDefault()
}
const visible = ref(true)
onActivated(() => {
  visible.value = true
  window.addEventListener('keydown', shortcut)
})
onDeactivated(() => {
  visible.value = false
  window.removeEventListener('keydown', shortcut)
})
onUnmounted(() => window.removeEventListener('keydown', shortcut))
</script>

<template>
  <div class="flex h-full flex-col bg-surface-app">
    <header data-drag-region class="flex h-11 shrink-0 items-center gap-1 border-b border-line bg-surface-panel px-2">
      <WorkbenchMenu />
      <button data-no-drag class="tab" :class="{ selected: !active }" title="文档首页" @click="select('')">
        <House class="size-4" />文档首页
      </button>
      <div ref="strip" data-no-drag class="flex min-w-0 gap-1 overflow-x-auto [scrollbar-width:thin]">
        <div v-for="tab in tabs" :key="tab.id" class="tab" :class="{ selected: active === tab.id }"
          @auxclick.middle.prevent="closeTab(tab)">
          <button class="flex min-w-0 flex-1 cursor-pointer items-center gap-2" :aria-pressed="active === tab.id"
            :title="tab.title" @click="select(tab.id)">
            <component :is="icons[tab.kind]" class="size-4 shrink-0" />
            <span class="truncate">{{ tab.title || OFFICE_KIND_TITLES[tab.kind] }}</span>
            <span v-if="!tab.imported && !isListed(tab.id)" class="size-1.5 shrink-0 rounded-full bg-neutral-400" title="尚未保存到最近使用" />
            <span v-if="busy(tab)" class="size-2 shrink-0 rounded-full bg-emerald-600" title="AI 工作中" />
          </button>
          <button class="cursor-pointer rounded p-1 hover:bg-neutral-200" :aria-label="`关闭 ${tab.title}`" @click="closeTab(tab)"><X class="size-3.5" /></button>
        </div>
      </div>
      <NDropdown trigger="click" :options="options" @select="key => key === 'import' ? importFile() : createDocument(key)">
        <button data-no-drag title="新建标签" class="shrink-0 cursor-pointer rounded-lg p-2 hover:bg-surface-hover"><Plus class="size-4" /></button>
      </NDropdown>
      <span class="min-w-10 flex-1" />
      <button v-if="active" data-no-drag class="flex shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 py-1.5 text-body-sm hover:bg-surface-hover" title="保存 (Ctrl+S)" @click="save(active)"><Save class="size-4" />保存</button>
      <WindowControls />
    </header>
    <div v-if="!active" class="flex min-h-0 flex-1">
      <OfficeSidebar view="home" v-model:filter="filter" @update:view="kind => kind !== 'home' && createDocument(kind)" />
      <main class="flex min-h-0 min-w-0 flex-1 flex-col">
        <OfficeHome v-model:filter="filter" @create="createDocument" @open="openDocument" @import="importFile" />
      </main>
    </div>
    <!-- Preserve undo history, selection and the per-tab Agent while another tab is in front. -->
    <main v-for="tab in tabs" v-show="tab.id === active" :key="tab.id" :inert="tab.id !== active" class="flex min-h-0 flex-1 flex-col">
      <WordEditor v-if="tab.kind === 'doc'" :ref="el => register(tab.id, el)" v-model:title="tab.title" :active="visible && tab.id === active" :doc-id="tab.id"
        :draft="tab.draft" :initial-import="tab.imported?.kind === 'doc' ? tab.imported.data : undefined" @home="select('')" @import="importFile" />
      <SheetEditor :active="visible && tab.id === active" v-else-if="tab.kind === 'sheet'" :ref="el => register(tab.id, el)" :doc-id="tab.id" :title="tab.title"
        :initial-import="tab.imported?.kind === 'sheet' ? tab.imported.data : undefined" @home="select('')" @import="importFile" />
      <SlideEditor v-else :ref="el => register(tab.id, el)" :active="visible && tab.id === active" :doc-id="tab.id" :title="tab.title"
        :initial-import="tab.imported?.kind === 'slide' ? tab.imported.data : undefined" @home="select('')" @import="importFile" />
    </main>
  </div>
</template>

<style scoped>
.tab { display:flex; align-items:center; flex:none; gap:8px; height:32px; padding:0 10px; border-radius:7px; color:var(--color-neutral-600); font-size:13px; cursor:pointer }
div.tab { width:clamp(136px,15vw,204px); padding-right:5px }
.tab:hover { background:var(--color-surface-hover) }
.tab.selected { background:var(--color-surface-raised); color:var(--color-neutral-900); box-shadow:0 1px 3px #17171712,inset 0 0 0 1px #1717170c }
</style>
