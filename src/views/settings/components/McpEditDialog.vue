<script setup lang="ts">
// 新建 / 编辑 MCP：类型分段切换 + stdio(command/args/env) / http·sse(url/headers) 动态字段。
// 保存经 mcp store（不直接 invoke）；凭据值默认掩码，失败在对话框内显示中文原因。
import { ref, watch } from 'vue'
import { NForm, NFormItem, NInput, NModal } from 'naive-ui'
import { LoaderCircle, Plus, Trash2 } from 'lucide-vue-next'
import type { McpKeyValue, McpServerInput, McpServerView, McpTransport } from '../../../types/mcp'
import { mcpErrorMessage } from '../../../types/mcp'
import { useMcpStore } from '../../../stores/mcp'

const props = defineProps<{
  open: boolean
  /** 编辑对象；null = 新建 */
  server: McpServerView | null
}>()

const emit = defineEmits<{
  close: []
  saved: [server: McpServerView]
}>()

const store = useMcpStore()

const TRANSPORT_OPTIONS: { value: McpTransport; label: string; hint: string }[] = [
  { value: 'stdio', label: 'stdio', hint: '本机进程，通过命令与参数启动' },
  { value: 'http', label: 'HTTP', hint: '远程 Streamable HTTP 服务' },
  { value: 'sse', label: 'SSE', hint: '远程 Server-Sent Events 服务' },
]

const name = ref('')
const type = ref<McpTransport>('stdio')
const command = ref('')
const argsText = ref('')
const envRows = ref<McpKeyValue[]>([])
const url = ref('')
const headerRows = ref<McpKeyValue[]>([])
const saving = ref(false)
const errorText = ref<string | null>(null)

function blankRow(): McpKeyValue {
  return { name: '', value: '' }
}

watch(
  () => props.open,
  (open) => {
    if (!open) return
    errorText.value = null
    const server = props.server
    name.value = server?.name ?? ''
    type.value = server?.type ?? 'stdio'
    command.value = server?.command ?? ''
    argsText.value = (server?.args ?? []).join('\n')
    envRows.value = server ? server.env.map((row) => ({ ...row })) : [blankRow()]
    url.value = server?.url ?? ''
    headerRows.value = server ? server.headers.map((row) => ({ ...row })) : [blankRow()]
  },
)

function addEnvRow() {
  envRows.value.push(blankRow())
}

function removeEnvRow(index: number) {
  envRows.value.splice(index, 1)
  if (envRows.value.length === 0) envRows.value.push(blankRow())
}

function addHeaderRow() {
  headerRows.value.push(blankRow())
}

function removeHeaderRow(index: number) {
  headerRows.value.splice(index, 1)
  if (headerRows.value.length === 0) headerRows.value.push(blankRow())
}

/** 去掉全空行并裁剪空白；名称缺失的行保留下来供校验报错。 */
function cleanRows(rows: McpKeyValue[]): McpKeyValue[] {
  return rows
    .map((row) => ({ name: row.name.trim(), value: row.value.trim() }))
    .filter((row) => row.name !== '' || row.value !== '')
}

function validate(): string | null {
  if (!name.value.trim()) return 'MCP 名称不能为空'
  if (type.value === 'stdio') {
    if (!command.value.trim()) return 'stdio 类型必须填写启动命令'
    if (cleanRows(envRows.value).some((row) => !row.name)) return '环境变量名称不能为空'
    return null
  }
  const address = url.value.trim()
  if (!address) return '请填写服务地址'
  if (!/^https?:\/\//i.test(address)) return '服务地址必须以 http:// 或 https:// 开头'
  if (cleanRows(headerRows.value).some((row) => !row.name)) return '请求头名称不能为空'
  return null
}

function buildInput(): McpServerInput {
  const display = name.value.trim()
  const transport = type.value
  if (transport === 'stdio') {
    return {
      name: display,
      type: 'stdio',
      command: command.value.trim(),
      args: argsText.value
        .split(/\r?\n/)
        .map((arg) => arg.trim())
        .filter(Boolean),
      env: cleanRows(envRows.value),
      headers: [],
    }
  }
  return {
    name: display,
    type: transport,
    url: url.value.trim(),
    headers: cleanRows(headerRows.value),
    args: [],
    env: [],
  }
}

function close() {
  if (saving.value) return
  emit('close')
}

function onUpdateShow(value: boolean) {
  if (!value) close()
}

async function save() {
  errorText.value = null
  const invalid = validate()
  if (invalid) {
    errorText.value = invalid
    return
  }
  saving.value = true
  try {
    const input = buildInput()
    const saved = props.server
      ? await store.update(props.server.id, input)
      : await store.create(input)
    emit('saved', saved)
    emit('close')
  } catch (err) {
    errorText.value = mcpErrorMessage(err)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <NModal
    :show="props.open"
    preset="card"
    :title="props.server ? '编辑 MCP' : '新增 MCP'"
    :style="{ width: '640px' }"
    :mask-closable="!saving"
    :close-on-esc="!saving"
    @update:show="onUpdateShow"
  >
    <div class="max-h-[58vh] overflow-y-auto pr-1">
      <NForm label-placement="top" :show-require-mark="false">
        <NFormItem label="名称" required>
          <NInput
            v-model:value="name"
            placeholder="例如：context7"
            :maxlength="64"
            :disabled="saving"
            @keyup.enter="save"
          />
        </NFormItem>

        <NFormItem label="传输类型">
          <div class="flex w-full flex-wrap gap-1.5">
            <button
              v-for="option in TRANSPORT_OPTIONS"
              :key="option.value"
              type="button"
              class="h-8 cursor-pointer rounded-md border px-3 text-body-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40"
              :class="
                type === option.value
                  ? 'border-neutral-900 bg-neutral-100 text-neutral-900'
                  : 'border-line text-neutral-700 hover:bg-surface-panel'
              "
              :disabled="saving"
              :title="option.hint"
              :aria-pressed="type === option.value"
              @click="type = option.value"
            >
              {{ option.label }}
            </button>
          </div>
        </NFormItem>

        <!-- stdio：命令 / 参数 / 环境变量 -->
        <template v-if="type === 'stdio'">
          <NFormItem label="启动命令" required>
            <NInput
              v-model:value="command"
              placeholder="例如：uvx"
              :disabled="saving"
            />
          </NFormItem>

          <NFormItem label="参数">
            <NInput
              v-model:value="argsText"
              type="textarea"
              placeholder="每行一个参数，例如：mcp-server-fetch"
              :autosize="{ minRows: 2, maxRows: 6 }"
              :disabled="saving"
            />
          </NFormItem>

          <NFormItem label="环境变量">
            <div class="w-full space-y-1.5">
              <div
                v-for="(row, index) in envRows"
                :key="index"
                class="flex items-center gap-1.5"
              >
                <NInput
                  v-model:value="row.name"
                  class="min-w-0 flex-1"
                  placeholder="名称"
                  :disabled="saving"
                />
                <NInput
                  v-model:value="row.value"
                  class="min-w-0 flex-[1.4]"
                  type="password"
                  show-password-on="click"
                  placeholder="值（默认掩码）"
                  :disabled="saving"
                />
                <button
                  class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-surface-hover hover:text-red-500 disabled:cursor-not-allowed disabled:opacity-40"
                  type="button"
                  title="移除这一行"
                  :disabled="saving"
                  @click="removeEnvRow(index)"
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </div>
              <button
                class="flex h-7 cursor-pointer items-center gap-1 rounded-md px-1.5 text-caption text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-700 disabled:cursor-not-allowed disabled:opacity-40"
                type="button"
                :disabled="saving"
                @click="addEnvRow"
              >
                <Plus class="h-3 w-3" />
                添加环境变量
              </button>
            </div>
          </NFormItem>
        </template>

        <!-- http / sse：地址 / 请求头 -->
        <template v-else>
          <NFormItem label="服务地址" required>
            <NInput
              v-model:value="url"
              placeholder="https://mcp.example.com/mcp"
              :disabled="saving"
            />
          </NFormItem>

          <NFormItem label="请求头">
            <div class="w-full space-y-1.5">
              <div
                v-for="(row, index) in headerRows"
                :key="index"
                class="flex items-center gap-1.5"
              >
                <NInput
                  v-model:value="row.name"
                  class="min-w-0 flex-1"
                  placeholder="名称"
                  :disabled="saving"
                />
                <NInput
                  v-model:value="row.value"
                  class="min-w-0 flex-[1.4]"
                  type="password"
                  show-password-on="click"
                  placeholder="值（默认掩码）"
                  :disabled="saving"
                />
                <button
                  class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-surface-hover hover:text-red-500 disabled:cursor-not-allowed disabled:opacity-40"
                  type="button"
                  title="移除这一行"
                  :disabled="saving"
                  @click="removeHeaderRow(index)"
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </div>
              <button
                class="flex h-7 cursor-pointer items-center gap-1 rounded-md px-1.5 text-caption text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-700 disabled:cursor-not-allowed disabled:opacity-40"
                type="button"
                :disabled="saving"
                @click="addHeaderRow"
              >
                <Plus class="h-3 w-3" />
                添加请求头
              </button>
            </div>
          </NFormItem>
        </template>
      </NForm>

      <p class="text-micro leading-4 text-neutral-500">
        凭据仅保存在本机 MCP 注册表，界面不会在卡片上展示明文。
      </p>

      <p v-if="errorText" class="mt-2 rounded-md bg-red-50 px-2.5 py-1.5 text-caption text-red-600">
        {{ errorText }}
      </p>
    </div>

    <template #footer>
      <div class="flex items-center justify-between gap-2">
        <span class="text-micro text-neutral-500">保存后需新建或重连会话才生效</span>
        <div class="flex gap-2">
          <button
            class="cursor-pointer rounded-md border border-line px-3 py-1.5 text-body-sm text-neutral-700 transition-colors hover:bg-surface-panel disabled:cursor-not-allowed disabled:opacity-40"
            :disabled="saving"
            @click="close"
          >
            取消
          </button>
          <button
            class="flex cursor-pointer items-center gap-1.5 rounded-md bg-neutral-900 px-3 py-1.5 text-body-sm text-white transition-colors hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-40"
            :disabled="saving || !name.trim()"
            @click="save"
          >
            <LoaderCircle v-if="saving" class="h-3.5 w-3.5 animate-spin" />
            {{ props.server ? '保存' : '创建' }}
          </button>
        </div>
      </div>
    </template>
  </NModal>
</template>
