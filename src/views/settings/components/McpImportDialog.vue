<script setup lang="ts">
// 导入 MCP JSON：粘贴文本或（Tauri 下）选择文件；解析在 utils/mcpImport 完成，
// 条目逐条经 mcp store → mcpService 创建（不直接 invoke），同名冲突由后端判定、不覆盖。
// 只有全部成功才关闭；部分或全部失败时保留输入并在弹窗内列出失败原因。
import { computed, ref, watch } from 'vue'
import { NInput, NModal } from 'naive-ui'
import { FileJson, FolderOpen, LoaderCircle } from 'lucide-vue-next'
import { mcpErrorMessage } from '../../../types/mcp'
import { fsService } from '../../../services/fsService'
import { useMcpStore } from '../../../stores/mcp'
import { isTauri } from '../../../utils/isTauri'
import { parseMcpImport } from '../../../utils/mcpImport'

const props = defineProps<{ open: boolean }>()

const emit = defineEmits<{
  close: []
  imported: [count: number]
}>()

const store = useMcpStore()
const browserMode = computed(() => !isTauri())

const text = ref('')
const importing = ref(false)
/** 解析阶段的错误（格式 / 形状 / 被跳过的条目） */
const errors = ref<string[]>([])
/** 创建阶段的失败名单（名称 + 中文原因） */
const failures = ref<{ name: string; message: string }[]>([])
/** 部分成功时已创建的条数（0 表示全部失败） */
const importedCount = ref(0)

const PLACEHOLDER = `{
  "mcpServers": {
    "context7": {
      "command": "npx",
      "args": ["-y", "@upstash/context7-mcp"]
    },
    "remote-docs": {
      "type": "http",
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}`

watch(
  () => props.open,
  (open) => {
    if (!open) return
    text.value = ''
    errors.value = []
    failures.value = []
    importedCount.value = 0
    importing.value = false
  },
)

function close() {
  if (importing.value) return
  emit('close')
}

function onUpdateShow(value: boolean) {
  if (!value) close()
}

/** 原生文件选择 → 读文本填入 textarea；浏览器模式不显示该按钮 */
async function pickFile() {
  if (importing.value) return
  errors.value = []
  failures.value = []
  importedCount.value = 0
  try {
    const path = await fsService.pickFile()
    if (!path) return
    const content = await fsService.readText(path)
    if (content === null) {
      errors.value = ['文件读取失败或内容为空']
      return
    }
    text.value = content
  } catch (err) {
    errors.value = [mcpErrorMessage(err)]
  }
}

async function runImport() {
  if (importing.value || !text.value.trim()) return
  errors.value = []
  failures.value = []
  importedCount.value = 0

  const parsed = parseMcpImport(text.value)
  errors.value = parsed.errors
  if (parsed.servers.length === 0) return

  importing.value = true
  const failed: { name: string; message: string }[] = []
  let created = 0
  try {
    // 必须顺序创建：同名条目要按后端判定逐条失败，不能并发也不能覆盖
    for (const input of parsed.servers) {
      try {
        await store.create(input)
        created += 1
      } catch (err) {
        failed.push({ name: input.name, message: mcpErrorMessage(err) })
      }
    }
  } finally {
    importing.value = false
  }

  importedCount.value = created
  // 解析阶段被跳过的条目也算未完成：不能因为「创建都成功」就把弹窗关掉，
  // 否则用户看不到哪些条目被丢弃（静默丢条目）。
  if (failed.length === 0 && errors.value.length === 0) {
    emit('imported', created)
    emit('close')
    return
  }
  failures.value = failed
}
</script>

<template>
  <NModal
    :show="props.open"
    preset="card"
    title="导入 MCP JSON"
    :style="{ width: '640px' }"
    :mask-closable="!importing"
    :close-on-esc="!importing"
    @update:show="onUpdateShow"
  >
    <p class="text-body-sm leading-5 text-neutral-500">
      支持 Claude Desktop / Cursor 的
      <code class="rounded bg-neutral-100 px-1 font-mono text-caption">mcpServers</code>
      映射、本应用导出的
      <code class="rounded bg-neutral-100 px-1 font-mono text-caption">servers</code>
      数组，以及单个 server 对象或顶层数组。名称重复的条目会导入失败，不会覆盖已有 MCP。
    </p>

    <div v-if="!browserMode" class="mt-2">
      <button
        class="flex cursor-pointer items-center gap-1.5 rounded-md border border-line px-2.5 py-1.5 text-body-sm text-neutral-700 transition-colors hover:bg-surface-panel disabled:cursor-not-allowed disabled:opacity-40"
        type="button"
        :disabled="importing"
        @click="pickFile"
      >
        <FolderOpen class="h-3.5 w-3.5" />
        选择 JSON 文件
      </button>
    </div>

    <NInput
      v-model:value="text"
      class="mt-3 font-mono text-body-sm"
      type="textarea"
      :placeholder="PLACEHOLDER"
      :autosize="{ minRows: 10, maxRows: 18 }"
      :disabled="importing"
      :input-props="{ spellcheck: false }"
    />

    <!-- 解析错误：格式不正确 / 结构不支持 / 条目被跳过 -->
    <div v-if="errors.length > 0" class="mt-3 rounded-md bg-red-50 px-2.5 py-2">
      <p class="text-caption font-medium text-red-600">
        <template v-if="importedCount > 0">已导入 {{ importedCount }} 个；</template>以下内容未被导入
      </p>
      <ul class="mt-1 list-disc space-y-0.5 pl-4 text-caption leading-4 text-red-600">
        <li v-for="(item, index) in errors" :key="`err-${index}`">{{ item }}</li>
      </ul>
    </div>

    <!-- 创建失败：部分或全部失败，保留输入供用户修正后重试 -->
    <div v-if="failures.length > 0" class="mt-2 rounded-md bg-red-50 px-2.5 py-2">
      <p class="text-caption font-medium text-red-600">
        已导入 {{ importedCount }} 个，{{ failures.length }} 个创建失败
      </p>
      <ul class="mt-1 list-disc space-y-0.5 pl-4 text-caption leading-4 text-red-600">
        <li v-for="(item, index) in failures" :key="`fail-${index}`">
          「{{ item.name }}」：{{ item.message }}
        </li>
      </ul>
    </div>

    <template #footer>
      <div class="flex items-center justify-between gap-2">
        <span class="flex items-center gap-1 text-micro text-neutral-500">
          <FileJson class="h-3.5 w-3.5" />
          导入后需新建或重连会话才生效
        </span>
        <div class="flex gap-2">
          <button
            class="cursor-pointer rounded-md border border-line px-3 py-1.5 text-body-sm text-neutral-700 transition-colors hover:bg-surface-panel disabled:cursor-not-allowed disabled:opacity-40"
            type="button"
            :disabled="importing"
            @click="close"
          >
            取消
          </button>
          <button
            class="flex cursor-pointer items-center gap-1.5 rounded-md bg-neutral-900 px-3 py-1.5 text-body-sm text-white transition-colors hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-40"
            type="button"
            :disabled="importing || !text.trim()"
            @click="runImport"
          >
            <LoaderCircle v-if="importing" class="h-3.5 w-3.5 animate-spin" />
            导入
          </button>
        </div>
      </div>
    </template>
  </NModal>
</template>
