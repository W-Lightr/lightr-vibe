<script setup lang="ts">
// MCP 管理分区：页头（计数 / 搜索 / 导入 JSON / 新增）+ 三列卡片网格。
// 数据来自 mcp store；编辑、复制、启停、删除、分配均经 store → service，组件不直接 invoke。
import { computed, onMounted, reactive, ref } from 'vue'
import { useDialog, useMessage } from 'naive-ui'
import { FileJson, Plus, Search } from 'lucide-vue-next'
import type { EngineWire } from '../../../types/engine'
import type { McpServerView } from '../../../types/mcp'
import { mcpErrorMessage } from '../../../types/mcp'
import { mcpServerJson } from '../../../utils/mcpJson'
import { useMcpStore } from '../../../stores/mcp'
import { isTauri } from '../../../utils/isTauri'
import McpCard from './McpCard.vue'
import McpEditDialog from './McpEditDialog.vue'
import McpImportDialog from './McpImportDialog.vue'

const store = useMcpStore()
const message = useMessage()
const dialog = useDialog()

const search = ref('')
const editOpen = ref(false)
const editing = ref<McpServerView | null>(null)
const importOpen = ref(false)
const busyIds = reactive(new Set<string>())

const browserMode = computed(() => !isTauri())

/** 本地过滤：名称 / 服务地址 / 启动命令 */
const filtered = computed<McpServerView[]>(() => {
  const keyword = search.value.trim().toLowerCase()
  if (!keyword) return store.servers
  return store.servers.filter(
    (server) =>
      server.name.toLowerCase().includes(keyword) ||
      (server.url ?? '').toLowerCase().includes(keyword) ||
      (server.command ?? '').toLowerCase().includes(keyword),
  )
})

function errorText(err: unknown): string {
  return mcpErrorMessage(err)
}

function openCreate() {
  editing.value = null
  editOpen.value = true
}

function openEdit(server: McpServerView) {
  editing.value = server
  editOpen.value = true
}

function onSaved(server: McpServerView) {
  message.success(`已保存「${server.name}」，新建或重连会话后生效`)
}

function confirmDelete(server: McpServerView) {
  dialog.warning({
    title: '删除 MCP',
    content: `确定删除「${server.name}」吗？删除后新建会话不再注入该 MCP，已打开的会话不受影响。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await store.remove(server.id)
        message.success(`已删除「${server.name}」`)
      } catch (err) {
        message.error(errorText(err))
      }
    },
  })
}

async function onToggle(server: McpServerView) {
  busyIds.add(server.id)
  const target = !server.enabled
  try {
    await store.setEnabled(server.id, target)
    message.success(`已${target ? '启用' : '停用'}「${server.name}」，新建或重连会话后生效`)
  } catch (err) {
    message.error(errorText(err))
  } finally {
    busyIds.delete(server.id)
  }
}

async function onCopy(server: McpServerView) {
  busyIds.add(server.id)
  try {
    const next = await store.copy(server.id)
    message.success(`已复制为「${next.name}」`)
  } catch (err) {
    message.error(errorText(err))
  } finally {
    busyIds.delete(server.id)
  }
}

/** 复制单条 MCP 的通用 JSON 配置（含 env / headers），便于粘贴到其他客户端 */
async function onCopyJson(server: McpServerView) {
  try {
    await navigator.clipboard.writeText(mcpServerJson(server))
    message.success(`已复制「${server.name}」的 JSON 配置`)
  } catch {
    message.error('复制失败，请检查剪贴板权限')
  }
}

async function onAssign(server: McpServerView, agents: EngineWire[]) {
  busyIds.add(server.id)
  try {
    await store.assign(server.id, agents)
    message.success(`已更新「${server.name}」的分配，新建或重连会话后生效`)
  } catch (err) {
    message.error(errorText(err))
  } finally {
    busyIds.delete(server.id)
  }
}

onMounted(async () => {
  try {
    await store.load()
  } catch (err) {
    message.error(errorText(err))
  }
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <!-- 页头：标题 / 计数 / 搜索 / 新增 -->
    <header class="shrink-0 border-b border-neutral-200 bg-white px-5 py-4">
      <div class="flex flex-wrap items-center gap-2">
        <h2 class="text-[15px] font-semibold text-neutral-900">MCP</h2>
        <span class="rounded-full bg-neutral-100 px-1.5 py-0.5 text-[11px] text-neutral-500">
          {{ store.count }}
        </span>
        <span class="flex-1" />

        <label
          class="flex h-8 items-center gap-1.5 rounded-md border border-neutral-200 px-2 focus-within:border-neutral-900"
        >
          <Search class="h-3.5 w-3.5 shrink-0 text-neutral-400" />
          <input
            v-model="search"
            class="w-36 border-0 bg-transparent text-[12px] text-neutral-700 outline-none placeholder:text-neutral-400"
            placeholder="搜索名称 / 地址 / 命令"
          />
        </label>

        <button
          type="button"
          class="flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-neutral-200 px-2.5 text-[12px] text-neutral-600 transition-colors hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="store.loading"
          title="从 JSON 文本或文件批量导入 MCP"
          @click="importOpen = true"
        >
          <FileJson class="h-3.5 w-3.5" />
          导入 JSON
        </button>

        <button
          type="button"
          class="flex h-8 cursor-pointer items-center gap-1.5 rounded-md bg-neutral-900 px-2.5 text-[12px] text-white transition-colors hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="store.loading"
          @click="openCreate"
        >
          <Plus class="h-3.5 w-3.5" />
          新增 MCP
        </button>
      </div>

      <p class="mt-1.5 text-[11px] text-neutral-400">
        MCP 通过会话注入生效；新建或重连会话后才会加载。凭据仅保存在本机 <code class="font-mono">mcp.json</code>。
      </p>
    </header>

    <!-- 内容区：独立滚动 -->
    <div class="min-h-0 flex-1 overflow-y-auto bg-neutral-50 p-5">
      <!-- 浏览器模式提示条 -->
      <div
        v-if="browserMode"
        class="mb-3 rounded-md border border-neutral-300 bg-neutral-100 px-3 py-1.5 text-[11px] text-neutral-600"
      >
        浏览器模式：数据为内存 mock，不会读写真实 MCP 注册表或向会话注入。
      </div>

      <!-- 加载骨架：与卡片同高，避免加载完成时列表跳动 -->
      <div
        v-if="store.loading && store.servers.length === 0"
        class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
      >
        <div
          v-for="n in 6"
          :key="n"
          class="h-[100px] animate-pulse rounded-md border border-neutral-200 bg-white"
        />
      </div>

      <!-- 卡片网格：一行三个，窄卡压缩高度 -->
      <div
        v-else-if="filtered.length > 0"
        class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
      >
        <McpCard
          v-for="server in filtered"
          :key="server.id"
          :server="server"
          :busy="busyIds.has(server.id)"
          @edit="openEdit(server)"
          @copy="onCopy(server)"
          @copy-json="onCopyJson(server)"
          @toggle="onToggle(server)"
          @remove="confirmDelete(server)"
          @assign="onAssign(server, $event)"
        />
      </div>

      <!-- 空状态 -->
      <div v-else class="flex h-full min-h-[240px] flex-col items-center justify-center gap-2">
        <p class="text-[13px] text-neutral-500">
          {{ search.trim() ? '没有匹配的 MCP' : '还没有 MCP 服务' }}
        </p>
        <p v-if="!search.trim()" class="text-[11px] text-neutral-400">
          新增一个 stdio 或 http MCP，再分配给需要的 Agent。
        </p>
        <button
          v-if="!search.trim()"
          type="button"
          class="mt-1 flex cursor-pointer items-center gap-1.5 rounded-md bg-neutral-900 px-2.5 py-1.5 text-[12px] text-white transition-colors hover:bg-neutral-800"
          @click="openCreate"
        >
          <Plus class="h-3.5 w-3.5" />
          新增 MCP
        </button>
      </div>
    </div>

    <!-- 对话框 -->
    <McpEditDialog
      :open="editOpen"
      :server="editing"
      @close="editOpen = false"
      @saved="onSaved"
    />
    <McpImportDialog
      :open="importOpen"
      @close="importOpen = false"
      @imported="count => message.success(`已导入 ${count} 个 MCP，新建或重连会话后生效`)"
    />
  </div>
</template>
