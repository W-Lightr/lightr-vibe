<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import {
  ArrowRight, ArrowUpRight, Bot, ChevronLeft, ChevronRight, Code, FileText, Folder, FolderOpen,
  ListTodo, Pin, Presentation, Search, Settings, Table2, LayoutGrid, Zap,
} from 'lucide-vue-next'
import WindowControls from './coding/components/WindowControls.vue'
import LaunchArtwork from '../components/LaunchArtwork.vue'
import appLogo from '../../src-tauri/icons/icon.png'
import ToolGrid from './tools/ToolGrid.vue'
import { tools } from './tools/catalog'
import { useWorkbenchNavigation } from '../utils/workbenchWindow'
import { formatRelativeTime } from '../utils/time'
import { officeRecentEntries, toggleRecentStar } from '../services/officeRecent'
import { activities, statusText } from '../services/workbenchActivity'
import { canPickFolder, fsService, projectNameFromPath } from '../services/fsService'
import { useProjectStore } from '../stores/project'
import { useSessionStore } from '../stores/session'
import { useWorkspaceStore } from '../stores/workspace'
import type { EngineWire } from '../types/engine'
import type { Project } from '../types/project'

const NewSessionDialog = defineAsyncComponent(() => import('./coding/components/NewSessionDialog.vue'))
const { go } = useWorkbenchNavigation()
const projects = useProjectStore()
const sessions = useSessionStore()
const workspace = useWorkspaceStore()
const message = useMessage()
const desktop = canPickFolder()
const pending = ref<Project | null>(null)
const picking = ref(false)
const query = ref('')
const search = ref<HTMLInputElement>()
const filters = ['全部', '已固定', '项目', '文档'] as const
const filter = ref<typeof filters[number]>('全部')
const now = ref(Date.now())
const icons = { doc: FileText, sheet: Table2, slide: Presentation }
const nav = [
  ['tools', LayoutGrid, 'AI 工具箱'], ['tasks', ListTodo, '任务中心'],
  ['automations', Zap, '自动化'], ['agent', Bot, 'Agent 管理'],
] as const
const imageTool = tools.find(tool => tool.id === 'image')!
const featuredTools = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  return keyword ? tools.filter(tool => `${tool.name} ${tool.summary}`.toLowerCase().includes(keyword)) : []
})

function shortcut(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !pending.value) {
    e.preventDefault()
    search.value?.select()
  }
}
let timer: ReturnType<typeof setInterval>
onMounted(() => {
  window.addEventListener('keydown', shortcut)
  timer = setInterval(() => now.value = Date.now(), 60000)
})
onUnmounted(() => {
  window.removeEventListener('keydown', shortcut)
  clearInterval(timer)
})

function resumeSession(id: string) {
  const session = sessions.get(id)
  if (!session) return
  workspace.openSession(session.parentSessionId ?? id)
  if (session.parentSessionId) workspace.openDelegatedChild(id)
  if (session.projectId) projects.touchProject(session.projectId)
  void go('coding')
}

function resumeProject(project: Project) {
  const recent = sessions.sessions.filter(s => s.projectId === project.id && !s.parentSessionId)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0]
  const open = workspace.tabs.find(t => t.sessionId && sessions.get(t.sessionId)?.projectId === project.id)
  const id = open?.sessionId ?? recent?.id
  if (id) resumeSession(id)
  else pending.value = project
}

function startSession({ engineId }: { engineId: EngineWire }) {
  const project = pending.value
  if (!project) return
  const session = sessions.createDraft(workspace.selectedModel, {
    kind: 'folder', projectId: project.id, cwd: project.rootPath, engineId,
  })
  resumeSession(session.id)
}

async function openProject() {
  if (!desktop) return go('coding')
  if (picking.value) return
  picking.value = true
  try {
    const path = await fsService.pickFolder()
    if (!path) return
    await fsService.listDir(path, path)
    resumeProject(projects.addProject(path, projectNameFromPath(path)))
  } catch {
    message.error('打开项目失败，请检查目录是否可读。')
  } finally {
    picking.value = false
  }
}

function loadPins(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem('lightr.pinnedProjects') || '[]')
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : []
  } catch { return [] }
}
const pinned = ref(loadPins())
function pinProject(id: string) {
  pinned.value = pinned.value.includes(id) ? pinned.value.filter(key => key !== id) : [...pinned.value, id]
  try { localStorage.setItem('lightr.pinnedProjects', JSON.stringify(pinned.value)) }
  catch { message.warning('无法保存固定项目，下次启动后将重置。') }
}

const entries = computed(() => [
  ...projects.projects.map(p => ({
    id: `project:${p.id}`, title: p.name, detail: p.rootPath, type: '项目', updatedAt: p.lastOpenedAt,
    icon: Folder, pinned: pinned.value.includes(p.id), toggle: () => pinProject(p.id), open: () => resumeProject(p),
  })),
  ...officeRecentEntries.value.map(doc => ({
    id: `office:${doc.id}`, title: doc.title, detail: { doc: '文字文档', sheet: '电子表格', slide: '幻灯片' }[doc.kind],
    type: '文档', updatedAt: doc.updatedAt, icon: icons[doc.kind], pinned: doc.starred,
    toggle: () => toggleRecentStar(doc.id), open: () => go('office', doc.id),
  })),
].sort((a, b) => b.updatedAt - a.updatedAt))
const results = computed(() => entries.value.filter(item =>
  (filter.value === '全部' || filter.value === item.type || (filter.value === '已固定' && item.pinned)) &&
  `${item.title} ${item.detail}`.toLowerCase().includes(query.value.trim().toLowerCase()),
))
const pageSize = 5
const page = ref(1)
const pageCount = computed(() => Math.max(1, Math.ceil(results.value.length / pageSize)))
const pageEntries = computed(() => results.value.slice((page.value - 1) * pageSize, page.value * pageSize))
watch([query, filter], () => { page.value = 1 })
watch(pageCount, count => { page.value = Math.min(page.value, count) })
const activeSession = computed(() => sessions.get(workspace.activeSessionId))
const greeting = computed(() => {
  const h = new Date(now.value).getHours()
  return h < 6 ? '夜深了' : h < 12 ? '早上好' : h < 18 ? '下午好' : '晚上好'
})
const date = computed(() => new Date(now.value).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }))
function prefetchCoding() { void import('./coding/CodingWorkspace.vue').then(m => m.default).catch(() => undefined) }
function prefetchOffice() { void import('./office/OfficeWorkspaceView.vue').then(m => m.default).catch(() => undefined) }
</script>

<template>
  <div class="workbench flex h-full text-body text-neutral-800">
    <div class="flex min-w-0 flex-1 flex-col">
      <header data-drag-region>
        <img :src="appLogo" alt="" draggable="false" /><strong>Lightr Vibe</strong>
        <nav data-no-drag>
          <button v-for="[key, icon, label] in nav" :key="key" :title="label" :aria-label="label" @click="go(key)">
            <component :is="icon" /><span>{{ label }}</span><b v-if="key === 'tasks' && activities.length">{{ activities.length }}</b>
          </button>
          <button title="全局设置" aria-label="全局设置" @click="go('settings')"><Settings /></button>
        </nav>
        <WindowControls />
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto">
        <main class="mx-auto pb-6">
          <div class="intro mb-7 flex flex-wrap items-center justify-between gap-3">
            <div><p class="mb-1 text-body-sm text-neutral-500">{{ date }}</p>
              <h1 class="font-semibold tracking-tight text-neutral-900">{{ greeting }}，今天想做什么？</h1>
            </div>
            <label class="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-body-sm text-neutral-500 focus-within:border-neutral-500">
              <Search class="size-4" /><input ref="search" v-model="query" type="search" placeholder="搜索工具、项目和文档" class="w-44 text-neutral-800 outline-none" @keydown.esc="query = ''" /><kbd class="text-caption">Ctrl K</kbd>
            </label>
          </div>
          <div class="launchers grid">
            <div class="code-launch">
              <button class="launch code" @click="go('coding')" @mouseenter="prefetchCoding" @focus="prefetchCoding">
                <LaunchArtwork kind="code" /><b>编码</b><small>项目、终端与 AI 助手</small><ArrowRight />
              </button>
              <button v-if="desktop" class="pick" title="打开代码项目" aria-label="打开代码项目" :disabled="picking" @click="openProject"><FolderOpen class="size-4" /></button>
            </div>
            <button class="launch paper" @click="go('office')" @mouseenter="prefetchOffice" @focus="prefetchOffice">
              <LaunchArtwork kind="paper" /><b>文档创作</b><small>文档、表格与演示</small><ArrowUpRight />
            </button>
            <button class="launch image" :disabled="!imageTool.target" @click="imageTool.target && go(imageTool.target)">
              <LaunchArtwork kind="image" /><b>{{ imageTool.name }}</b><small>插画、海报与视觉创意</small><span v-if="!imageTool.target">规划中</span><ArrowRight v-else />
            </button>
            <button class="launch library" @click="go('knowledge')">
              <LaunchArtwork kind="library" /><b>知识库</b><small>资料整理与检索</small><ArrowRight />
            </button>
          </div>
          <section v-if="featuredTools.length">
            <div class="mb-3 flex items-center justify-between">
              <h2 class="!mb-0">{{ query.trim() ? '匹配的工具' : 'AI 工具箱' }}</h2>
              <button class="flex items-center gap-1 rounded-lg px-2 py-1 text-body-sm text-neutral-500 hover:bg-surface-hover" @click="go('tools')">全部工具 <ArrowRight class="size-4" /></button>
            </div>
            <ToolGrid :items="featuredTools" />
          </section>
          <section v-if="activities.length || activeSession">
            <h2>继续工作</h2>
            <div class="overflow-hidden rounded-xl border border-line">
              <button v-for="task in activities" :key="task.id" class="resume" @click="task.source === 'coding' ? resumeSession(task.id) : go('office', task.id.replace(/^office-(doc|sheet|slide)-/, ''))">
                <Bot /><span class="truncate">{{ task.source === 'coding' ? '编码' : '文档' }} · {{ task.title }}</span>
                <span class="ml-auto shrink-0 text-body-sm" :class="task.status === 'running' ? 'text-emerald-700' : 'text-amber-700'">{{ statusText[task.status] }}</span><ArrowRight />
              </button>
              <button v-if="activeSession && !workspace.isGenerating(activeSession.id)" class="resume" @click="go('coding')"><Code /><span class="truncate">{{ activeSession.title }}</span><small class="ml-auto shrink-0">继续编码</small><ArrowRight /></button>
            </div>
          </section>
          <section class="min-w-0">
            <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 class="!mb-0">最近使用 <span class="ml-1 text-body-sm font-normal text-neutral-500">{{ results.length }}</span></h2>
              <div class="ml-auto flex flex-wrap items-center gap-3">
              <div class="filters flex gap-1 text-body-sm text-neutral-500">
                <button v-for="f in filters" :key="f" class="rounded-md px-3 py-1 hover:bg-surface-hover" :class="{ current: filter === f }" :aria-pressed="filter === f" @click="filter = f">{{ f }}</button>
              </div>
              <div v-if="pageCount > 1" class="pager" role="group" aria-label="最近使用分页">
                <button aria-label="上一页" :disabled="page === 1" @click="page--"><ChevronLeft class="size-4" /></button>
                <span aria-live="polite">{{ page }} / {{ pageCount }}</span>
                <button aria-label="下一页" :disabled="page === pageCount" @click="page++"><ChevronRight class="size-4" /></button>
              </div>
              </div>
            </div>
            <div v-for="(item, index) in pageEntries" :key="item.id" class="entry flex items-center gap-2 border-t border-line-subtle pr-2 hover:bg-surface-app" :style="{ '--index': index }">
              <button class="flex min-w-0 flex-1 items-center gap-3 py-3 pl-2 text-left" :title="item.detail" @click="item.open">
                <component :is="item.icon" class="size-9 shrink-0 rounded-lg p-2" :class="item.type === '项目' ? 'bg-slate-100 text-slate-600' : item.icon === Table2 ? 'bg-emerald-50 text-emerald-700' : item.icon === Presentation ? 'bg-orange-50 text-orange-700' : 'bg-blue-50 text-blue-700'" />
                <span class="min-w-0 flex-1"><span class="block truncate font-medium">{{ item.title }}</span><small class="truncate">{{ item.detail }}</small></span>
                <small class="shrink-0">{{ formatRelativeTime(item.updatedAt, now) }}</small>
              </button>
              <button class="rounded-md p-2 hover:bg-surface-active" :title="item.pinned ? '取消固定' : '固定到最近使用'" :aria-pressed="item.pinned" @click="item.toggle"><Pin class="size-4" :class="item.pinned ? 'fill-current' : 'text-neutral-400'" /></button>
            </div>
            <div v-if="!results.length" class="flex items-center gap-3 border-t border-line py-6 text-neutral-500"><FolderOpen class="size-5" />{{ query || filter !== '全部' ? '没有匹配的记录' : '打开项目或保存文档后，就能在这里继续工作。' }}</div>
          </section>
        </main>
      </div>
    </div>
    <NewSessionDialog v-if="pending" open engine-only :default-project-id="pending.id" @close="pending = null" @confirm="startSession" />
  </div>
</template>

<style scoped>
.workbench { background:linear-gradient(#f8f9fc,white 500px) }
main { width:min(1120px,90%); padding-top:clamp(32px,6vh,74px) }
header { display:flex; align-items:center; gap:11px; height:64px; padding:0 18px 0 30px; background:#ffffffd9; border-bottom:1px solid var(--color-line-subtle); flex:none }
header img { width:33px; height:33px }
header strong { font-size:18px; letter-spacing:-.6px; white-space:nowrap }
nav { display:flex; align-items:center; gap:4px; margin-left:auto }
nav button { display:flex; align-items:center; gap:7px; padding:8px 12px; font-size:13px; font-weight:500; color:#535861; border-radius:9px }
nav button:hover,.resume:hover { background:var(--color-surface-hover) }
nav svg,.resume svg { width:17px; height:17px; flex:none }
nav button:last-child { margin-left:4px }
.code-launch { position:relative }
button { cursor:pointer }
.resume,.launch { display:flex; align-items:center; width:100%; gap:12px; text-align:left }
.current { color:#171717; background:var(--color-surface-active); font-weight:500 }
h1 { font-size:clamp(26px,2.35vw,36px); line-height:1.45 }
.intro label { background:#f8f9fa; border-radius:11px; height:42px }
.intro label:focus-within { background:white; box-shadow:0 0 0 3px var(--color-focus-ring) }
kbd { background:white; border:1px solid var(--color-line); padding:1px 6px; border-radius:5px }
.launchers { grid-template-columns:repeat(4,minmax(0,1fr)); gap:clamp(12px,1.45vw,22px) }
.launch { position:relative; overflow:hidden; flex-direction:column; align-items:flex-start; justify-content:flex-end; height:clamp(208px,19vw,250px); padding:0 clamp(16px,1.65vw,24px) 21px; gap:4px; border-radius:21px; color:#202838; background:linear-gradient(150deg,#e5efff,#f3f7ff); box-shadow:inset 0 0 0 1px #24344a0a,0 4px 9px #14223b05 }
.paper { background:linear-gradient(150deg,#faebd7,#fdf6ed); color:#493425 }
.image { background:linear-gradient(150deg,#ede5ff,#f9f3fc); color:#403153; cursor:default }
.library { background:linear-gradient(150deg,#dbf1eb,#f0faf6); color:#1d443b }
.launch b { font-size:21px; font-weight:600; letter-spacing:-.5px }
.launch small { color:inherit; opacity:.72; font-size:13px }
.launch span,.pick,.launch>svg:last-child { position:absolute; top:15px; right:15px }
.launch span { font-size:11px; padding:2px 8px; background:#ffffffb3; border-radius:12px }
.launch>svg:last-child { width:17px; height:17px; opacity:.65 }
.pick { top:auto; bottom:39px; border-radius:9px; padding:7px; background:#ffffff91 }
.pick:hover { background:white }
.filters { border-radius:9px; background:#f3f4f6; padding:3px }
.filters .current { background:white; box-shadow:var(--shadow-elev-1) }
.pager { display:flex; align-items:center; gap:6px; font-size:13px; font-variant-numeric:tabular-nums; color:#515761 }
.pager button { padding:6px; border:1px solid var(--color-line); border-radius:7px }
.pager button:disabled { opacity:.35; cursor:default }
.pager button:enabled:hover { background:var(--color-surface-hover) }
.entry { min-height:62px }
.entry button:first-child { padding-block:9px }
h2 { font-size:19px; font-weight:600 }
small { display:block; font-size:13px; color:#737373 }
section { margin-top:38px }
h2 { margin-bottom:14px }
.resume { padding:14px 16px }
.resume + .resume { border-top:1px solid var(--color-line-subtle) }
@keyframes arrive { from { opacity:0; transform:translateY(10px) } to { opacity:1; transform:none } }
@media(prefers-reduced-motion:no-preference) {
  .intro,.launchers,section,.entry { animation:arrive 280ms cubic-bezier(.2,.8,.2,1) backwards }
  .launchers { animation-delay:45ms }
  section { animation-delay:85ms }
  .entry { animation-delay:calc(var(--index) * 32ms) }
  .launch,.entry svg { transition:transform 220ms cubic-bezier(.2,.8,.2,1),box-shadow 220ms }
  nav button,.entry { transition:background-color 140ms }
  @media(hover:hover) and (pointer:fine) {
    .launch:enabled:hover { transform:translateY(-4px); box-shadow:0 14px 26px -12px #24344a42 }
    .entry:hover button:first-child svg { transform:translateX(2px) }
  }
  .launch:enabled:active { transform:scale(.99) }
}
@media(max-width:900px) {
  nav span { display:none }
  .launchers { grid-template-columns:repeat(2,minmax(0,1fr)) }
  .launch { height:190px; padding:16px }
  .launch small { font-size:12px }
  .launch span { margin-top:10px }
  .intro label { max-width:100% }
  .intro input { min-width:0 }
}
@media(max-width:600px) { header { padding:0 8px } header strong { display:none } nav button { padding:7px } .launch { height:174px; padding:12px } .launch b { font-size:18px } .pick { bottom:32px; right:8px } }
</style>
