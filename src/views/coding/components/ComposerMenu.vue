<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Component } from 'vue'
import { Cpu, FileSearch, Image, MessageCircle, Paperclip, Search, Shield, Terminal } from 'lucide-vue-next'
import { useMessage } from 'naive-ui'
import { EXECUTION_MODES, useWorkspaceStore } from '../../../stores/workspace'
import { useSessionStore } from '../../../stores/session'
import { useProjectStore } from '../../../stores/project'
import { ENGINE_LABELS, type EngineWire } from '../../../types/engine'
import type { AvailableSkill } from '../../../types/skills'
import type { MessageReference } from '../../../types/session'
import ReferenceCards from './ReferenceCards.vue'
import { skillsService } from '../../../services/skillsService'
import { fsService } from '../../../services/fsService'
import { isTauri } from '../../../utils/isTauri'

const props = defineProps<{
  engine: EngineWire
  cwd?: string
  sessionId?: string
  input: HTMLTextAreaElement | null
}>()
const draft = defineModel<string>({ required: true })
const chosen = defineModel<MessageReference[]>('references', { required: true })
const emit = defineEmits<{ images: []; model: [] }>()
const sessions = useSessionStore()
const projects = useProjectStore()
const workspace = useWorkspaceStore()
const message = useMessage()
const mode = ref<'all' | 'slash' | 'permission' | null>(null)
const query = ref('')
const selected = ref(0)
const search = ref<HTMLInputElement | null>(null)
const popup = ref<HTMLElement | null>(null)
const skills = ref<AvailableSkill[]>([])
const loading = ref(false)
const error = ref(false)
let start = 0
let end = 0
let request = 0

function close() {
  mode.value = null
  request++
  document.removeEventListener('pointerdown', outside, true)
}

function outside(event: PointerEvent) {
  const target = event.target as Element
  if (!popup.value?.contains(target) && !target.closest('[data-composer-plus]')) close()
}

let unlisten: (() => void) | undefined
let disposed = false
onMounted(async () => {
  if (!isTauri()) return
  try {
    const { getCurrentWebview } = await import('@tauri-apps/api/webview')
    const stop = await getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type !== 'drop' || !props.input) return
      const rect = props.input.parentElement?.getBoundingClientRect()
      if (!rect?.width || !rect.height) return
      const x = payload.position.x / window.devicePixelRatio
      const y = payload.position.y / window.devicePixelRatio
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return
      close()
      addFiles(payload.paths)
    })
    if (disposed) stop()
    else unlisten = stop
  } catch {
    // 旧版 WebView 不支持原生拖放时仍可从菜单选择文件。
  }
})
onBeforeUnmount(() => {
  disposed = true
  unlisten?.()
  close()
})
watch(() => [props.engine, props.cwd, props.sessionId] as const, close)

async function open(kind: 'all' | 'slash') {
  mode.value = kind
  selected.value = 0
  skills.value = []
  loading.value = true
  error.value = false
  document.addEventListener('pointerdown', outside, true)
  if (kind === 'all') void nextTick(() => search.value?.focus())
  const id = ++request
  try {
    const list = await skillsService.available(props.engine, props.cwd)
    if (id === request) skills.value = list
  } catch {
    if (id === request) error.value = true
  } finally {
    if (id === request) loading.value = false
  }
}

function toggle() {
  if (mode.value === 'all' || mode.value === 'permission') return close()
  query.value = ''
  void open('all')
}

function onInput(event: Event) {
  const input = event.target as HTMLTextAreaElement
  const before = input.value.slice(0, input.selectionStart)
  const match = before.match(/(?:^|\s)\/([^\s/]*)$/)
  if (!match) return close()
  end = input.selectionStart
  start = end - match[1].length - 1
  query.value = match[1]
  if (mode.value !== 'slash') void open('slash')
}

function finishSelection() {
  const slash = mode.value === 'slash'
  close()
  if (!slash) {
    props.input?.focus()
    return
  }
  draft.value = draft.value.slice(0, start) + draft.value.slice(end)
  const caret = start
  void nextTick(() => {
    props.input?.focus()
    props.input?.setSelectionRange(caret, caret)
    props.input?.dispatchEvent(new Event('input'))
  })
}

function chooseSkill({ name, path, source }: AvailableSkill) {
  if (!chosen.value.some((item) => item.kind === 'skill' && item.path === path)) {
    chosen.value = [...chosen.value, { kind: 'skill', name, path, source }]
  }
  finishSelection()
}

function chooseCommand(name: string) {
  chosen.value = [{ kind: 'command', name }, ...chosen.value.filter((item) => item.kind !== 'command')]
  finishSelection()
}

function removeReference(index: number) {
  chosen.value = chosen.value.filter((_, i) => i !== index)
  props.input?.focus()
}

function addFiles(paths: string[]) {
  const items = [...chosen.value]
  for (const path of paths) {
    const name = path.split(/[\\/]/).pop()
    if (!name || items.some((item) => item.kind === 'file' && item.path === path)) continue
    items.push({ kind: 'file', name, path })
  }
  chosen.value = items
  props.input?.focus()
}

async function file() {
  close()
  const id = request
  try {
    const paths = await fsService.pickReferences()
    if (paths.length && id === request) addFiles(paths)
  } catch {
    message.error('无法选择文件')
  }
}

interface Row {
  group: string
  icon: Component
  label: string
  detail: string
  run: () => void
}

const rows = computed(() => {
  const items: Row[] = []
  const key = query.value.trim().toLowerCase().replace(/^\//, '')
  function add(group: string, icon: Component, label: string, detail: string, run: () => void) {
    if (!key || (group + ' ' + label + ' ' + detail).toLowerCase().includes(key)) {
      items.push({ group, icon, label, detail, run })
    }
  }
  if (mode.value === 'permission') {
    for (const option of EXECUTION_MODES) {
      add('权限', Shield, option.label, workspace.executionMode === option.value ? '当前模式' : option.value, () => {
        workspace.executionMode = option.value
        close()
        props.input?.focus()
      })
    }
    return items
  }
  if (mode.value === 'all') {
    if (isTauri()) add('界面操作', Paperclip, '文件', 'file · 引用本地文件（可多选）', file)
    add('界面操作', Image, isTauri() ? '图片' : '文件', 'file · 添加图片附件', () => { close(); emit('images') })
    add('界面操作', Shield, '权限', 'permission · 切换执行模式', () => {
      query.value = ''
      mode.value = 'permission'
      selected.value = 0
      search.value?.focus()
    })
    add('界面操作', Cpu, '模型', 'model · 选择本会话使用的模型', () => { close(); emit('model') })
  }
  const commands = sessions.get(props.sessionId)?.availableCommands ?? []
  function addCommands() {
    for (const cmd of commands) {
      const name = '/' + cmd.name.replace(/^\//, '')
      add('原生命令', Terminal, name, cmd.description ?? '', () => chooseCommand(name))
    }
  }
  if (mode.value === 'all') addCommands()
  for (const skill of skills.value) {
    const detail = [skill.project ? '项目' : '全局', skill.source, skill.path, skill.description].filter(Boolean).join(' · ')
    add('Skills 技能', FileSearch, skill.name, detail, () => chooseSkill(skill))
  }
  if (mode.value === 'slash') addCommands()
  if (mode.value === 'all') {
    for (const session of sessions.sessions) {
      if (session.origin === 'delegation') continue
      const project = projects.get(session.projectId)?.name ?? '临时会话'
      add('会话', MessageCircle, session.title, project + ' · ' + ENGINE_LABELS[session.engineId], () => {
        close()
        workspace.openSession(session.id)
      })
    }
  }
  return items
})

watch(query, () => {
  selected.value = 0
  popup.value?.querySelector('[role="listbox"]')?.scrollTo(0, 0)
})
function keydown(event: KeyboardEvent) {
  if (!mode.value || event.isComposing || event.shiftKey) return false
  if (mode.value === 'slash' && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
    close()
    return false
  }
  const count = rows.value.length
  if (event.key === 'Escape') {
    close()
    props.input?.focus()
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (count) selected.value = (selected.value + (event.key === 'ArrowDown' ? 1 : -1) + count) % count
    void nextTick(() => popup.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }))
  } else if (event.key === 'Enter' || event.key === 'Tab') {
    if (!count && !loading.value && mode.value === 'slash' && query.value) {
      close()
      return false
    }
    rows.value[selected.value]?.run()
  } else return false
  event.preventDefault()
  event.stopPropagation()
  return true
}
defineExpose({ toggle, onInput, keydown, close })
</script>

<template>
  <ReferenceCards :references="chosen" removable class="px-4 pt-3" @remove="removeReference" />
  <div
    v-if="mode" ref="popup"
    class="absolute inset-x-0 z-40 flex max-h-[min(400px,45vh)] flex-col rounded-xl border border-line bg-surface-raised p-1.5 shadow-elev-3"
    :class="sessionId ? 'bottom-full mb-2' : 'top-full mt-2'"
  >
    <label v-if="mode !== 'slash'" class="mb-1 flex shrink-0 items-center gap-2 rounded-lg border border-line px-2.5 py-2">
      <Search class="h-4 w-4 text-neutral-500" />
      <input ref="search" v-model="query" class="min-w-0 flex-1 bg-transparent text-body outline-none"
        :placeholder="mode === 'permission' ? '搜索权限模式' : '搜索指令、技能、会话或 Agent…'" @keydown="keydown" />
    </label>
    <div class="min-h-0 overflow-y-auto" role="listbox" aria-label="指令与技能">
      <template v-for="(row, index) in rows" :key="index">
        <div v-if="row.group !== rows[index - 1]?.group" class="px-2 pt-1.5 pb-1 text-caption font-medium text-neutral-500">{{ row.group }}</div>
        <button type="button" role="option" :aria-selected="index === selected" :title="row.detail"
          class="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-body text-neutral-800"
          :class="index === selected && 'bg-surface-active'"
          @mousemove="selected = index" @mousedown.prevent @click="row.run">
          <component :is="row.icon" class="h-3.5 w-3.5 shrink-0 text-neutral-500" />
          <span class="max-w-[55%] truncate font-medium">{{ row.label }}</span>
          <span class="min-w-0 flex-1 truncate text-caption text-neutral-500" :class="row.group !== 'Skills 技能' && 'text-right'">{{ row.detail }}</span>
        </button>
      </template>
      <p v-if="mode !== 'permission' && (loading || error || !rows.length)" class="p-2 text-body-sm text-neutral-500">
        {{ loading ? '正在读取技能…' : error ? '技能读取失败，请重新打开重试' : '没有匹配的技能或命令' }}
      </p>
    </div>
  </div>
</template>
