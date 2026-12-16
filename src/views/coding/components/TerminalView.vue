<script setup lang="ts">
// 右侧栏「终端」页签：xterm + PTY 后端（terminal_* 命令）。
//
// 生命周期：首次进入页签时挂载（KeepAlive 缓存），切走不杀进程；离开编码
// 工作区（RightPanel 卸载）时关闭 shell。输出经全局事件流式写入 xterm。
import '@xterm/xterm/css/xterm.css'
import { computed, nextTick, onActivated, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { Eraser, LoaderCircle, RotateCw, SquareTerminal } from 'lucide-vue-next'
import { useProjectStore } from '../../../stores/project'
import { useSessionStore } from '../../../stores/session'
import { useWorkspaceStore } from '../../../stores/workspace'
import { isTauri } from '../../../utils/isTauri'
import {
  TERMINAL_EXIT_EVENT,
  TERMINAL_OUTPUT_EVENT,
  terminalService,
  type TerminalExitPayload,
  type TerminalOutputPayload,
} from '../../../services/terminalService'

const workspace = useWorkspaceStore()
const sessionStore = useSessionStore()
const projectStore = useProjectStore()

/** 浏览器预览没有 PTY：直接给出说明，不渲染假终端。 */
const supported = isTauri()

/** 终端启动目录跟随当前会话所在项目（切项目后重启终端生效）。 */
const projectRoot = computed(() => {
  const session = sessionStore.get(workspace.activeSessionId)
  return projectStore.get(session?.projectId)?.rootPath ?? ''
})

const hostEl = ref<HTMLDivElement | null>(null)
const term = shallowRef<Terminal | null>(null)
const fitAddon = new FitAddon()
const sessionId = ref<string | null>(null)
const cwd = ref('')
const shell = ref('')
const starting = ref(false)
const exited = ref(false)
const error = ref('')

const unlisteners: UnlistenFn[] = []
let resizeObserver: ResizeObserver | null = null
let resizeTimer: number | undefined
/** 组件已卸载：异步回调（listen / open）返回后不要再注册监听或留下 shell。 */
let disposed = false

const title = computed(() => cwd.value || '终端')

function syncSize(): void {
  const instance = term.value
  const host = hostEl.value
  if (!instance || !host) return
  // 右栏被收起时宿主宽度为 0：跳过 fit，避免把 PTY 压成 1 列。
  if (host.clientWidth < 40 || host.clientHeight < 40) return
  try {
    fitAddon.fit()
  } catch {
    return
  }
  const id = sessionId.value
  if (id) void terminalService.resize(id, instance.cols, instance.rows).catch(() => undefined)
}

function scheduleSync(): void {
  if (resizeTimer) window.clearTimeout(resizeTimer)
  resizeTimer = window.setTimeout(() => {
    resizeTimer = undefined
    syncSize()
  }, 120)
}

function newSessionId(): string {
  return `term-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

async function start(): Promise<void> {
  const instance = term.value
  if (!supported || !instance) return
  starting.value = true
  error.value = ''
  exited.value = false
  const id = newSessionId()
  // 先登记 id：ConPTY 启动即可能发 CSI 6n，监听器只收当前 id 的输出。
  sessionId.value = id
  try {
    const info = await terminalService.open({
      id,
      cwd: projectRoot.value || undefined,
      cols: instance.cols,
      rows: instance.rows,
    })
    if (disposed) {
      // 卸载与 open 竞态：会话已在 Rust 侧登记，必须补一次关闭，避免孤儿 shell。
      void terminalService.close(info.id).catch(() => undefined)
      return
    }
    cwd.value = info.cwd
    shell.value = info.shell
    instance.focus()
  } catch (e) {
    if (sessionId.value === id) sessionId.value = null
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    starting.value = false
  }
}

/** 关闭旧 shell → 清屏 → 重新按当前尺寸启动。 */
async function restart(): Promise<void> {
  if (!supported) return
  const id = sessionId.value
  sessionId.value = null
  exited.value = false
  if (id) {
    try {
      await terminalService.close(id)
    } catch {
      // 会话可能已自然退出：继续重启即可。
    }
  }
  term.value?.reset()
  await start()
}

function clearScreen(): void {
  term.value?.clear()
}

onMounted(async () => {
  if (!supported || !hostEl.value) return

  const instance = new Terminal({
    fontSize: 12.5,
    fontFamily: '"JetBrains Mono", Consolas, "Courier New", monospace',
    cursorBlink: true,
    scrollback: 5000,
    theme: {
      background: '#1e1e1e',
      foreground: '#e5e5e5',
      cursor: '#e5e5e5',
      selectionBackground: '#3b3b3b',
    },
  })
  instance.loadAddon(fitAddon)
  instance.open(hostEl.value)
  fitAddon.fit()
  term.value = instance

  instance.onData((data) => {
    const id = sessionId.value
    if (id) void terminalService.write(id, data).catch(() => undefined)
  })

  // 先注册事件再启动，避免 shell 首屏输出丢失。
  const offOutput = await listen<TerminalOutputPayload>(TERMINAL_OUTPUT_EVENT, (event) => {
    if (event.payload.id !== sessionId.value) return
    term.value?.write(event.payload.data)
  })
  if (disposed) {
    offOutput()
    return
  }
  unlisteners.push(offOutput)

  const offExit = await listen<TerminalExitPayload>(TERMINAL_EXIT_EVENT, (event) => {
    if (event.payload.id !== sessionId.value) return
    sessionId.value = null
    exited.value = true
    const code = event.payload.code
    term.value?.write(
      `\r\n\x1b[90m[进程已退出${code == null ? '' : `，退出码 ${code}`}]\x1b[0m\r\n`,
    )
  })
  if (disposed) {
    offExit()
    return
  }
  unlisteners.push(offExit)

  await start()

  resizeObserver = new ResizeObserver(() => scheduleSync())
  resizeObserver.observe(hostEl.value)
})

onActivated(() => {
  // KeepAlive 缓存回来的页签：宿主宽度可能变过，重新 fit 并聚焦。
  nextTick(() => {
    syncSize()
    term.value?.focus()
  })
})

onBeforeUnmount(() => {
  disposed = true
  if (resizeTimer) window.clearTimeout(resizeTimer)
  resizeObserver?.disconnect()
  resizeObserver = null
  for (const off of unlisteners.splice(0)) off()
  const id = sessionId.value
  sessionId.value = null
  if (id) void terminalService.close(id).catch(() => undefined)
  term.value?.dispose()
  term.value = null
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col bg-white">
    <!-- 工具条：启动目录 + 清屏 / 重启 -->
    <div class="flex h-8 shrink-0 items-center gap-1 border-b border-line px-2 text-caption text-neutral-500">
      <SquareTerminal class="h-3.5 w-3.5 shrink-0" />
      <span class="min-w-0 flex-1 truncate" :title="shell ? `${shell} · ${title}` : title">
        {{ title }}
      </span>
      <button
        class="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-neutral-500 hover:bg-neutral-200 hover:text-neutral-700 disabled:cursor-not-allowed disabled:opacity-40"
        title="清屏"
        :disabled="!term"
        @click="clearScreen"
      >
        <Eraser class="h-3 w-3" />
      </button>
      <button
        class="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-neutral-500 hover:bg-neutral-200 hover:text-neutral-700 disabled:cursor-not-allowed disabled:opacity-40"
        :title="exited ? '重新启动终端' : '重启终端'"
        :disabled="starting"
        @click="restart"
      >
        <LoaderCircle v-if="starting" class="h-3 w-3 animate-spin" />
        <RotateCw v-else class="h-3 w-3" />
      </button>
    </div>

    <div v-if="!supported" class="flex flex-1 items-center justify-center px-4 text-center text-body-sm text-neutral-500">
      终端需要在桌面端使用。
    </div>

    <div v-else class="relative min-h-0 flex-1 bg-[#1e1e1e]">
      <div ref="hostEl" class="h-full w-full" />
      <p
        v-if="error"
        class="absolute inset-x-0 bottom-0 bg-rose-600/90 px-2 py-1 text-caption text-white"
      >
        {{ error }}
      </p>
    </div>
  </div>
</template>
