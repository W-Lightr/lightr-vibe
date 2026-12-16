// Office 窗口专用的 Lightr Agent 会话：独立 connId，不依赖主窗口的 session store。
// why: Office 是独立 WebView；这里直接使用 acpService 的底层能力，
// 通过 lightr-office MCP 读写主进程注册的文档 JSON。
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAcpPermission } from './useAcpPermission'
import { useAcpQuestion } from './useAcpQuestion'
import { engineService } from '../services/engineService'
import { globalDefault, officeDefault } from '../services/workspacePreferences'
import { activities, setOfficeActivity } from '../services/workbenchActivity'
import { officeReferencePrompt, type OfficeReference } from '../services/officeReferences'
import { ENGINE_LABELS, type AcpAgentInfo, type EngineWire } from '../types/engine'
import { acpService } from '../services/acpService'
import { onUpdate } from '../services/acpEvents'
import { initAppData, tmpSessionDirSync } from '../utils/appData'
import { createId } from '../utils/id'
import type { AcpToolCallStatus, AcpToolCallUpdate, AcpUpdateEvent } from '../types/acp'
import type { ToolCallPartData } from '../types/contentPart'

export type OfficeAgentStatus = 'idle' | 'connecting' | 'ready' | 'generating' | 'error'
export type OfficeAgentMode = 'doc' | 'slide' | 'sheet'

export interface OfficeAgentMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  status: 'streaming' | 'done' | 'error'
  agentName?: string
  sources?: string[]
  /** 助手消息附带的工具调用（按到达顺序） */
  tools: ToolCallPartData[]
  /** 思考过程；折叠展示，不混进正文 */
  reasoning?: string
  /** 本轮开始时间 / 结束耗时（用于「工作了 X 秒」标题） */
  startedAt?: number
  durationMs?: number | null
}

const SYSTEM_PROMPTS: Record<OfficeAgentMode, string> = {
  doc:
    '你正在编辑 Lightr 的 Office 文档。请先调用 office_get_document 读取当前 Tiptap JSON，' +
    '再用 office_apply_ops 做结构化修改。优先使用块索引定位；不要编造不存在的块。' +
    '用户请求：',
  slide:
    '你正在编辑 Lightr 的演示文稿。请先调用 slide_get 读取当前 slides JSON，' +
    '再用 slide_apply_ops 修改。slideIndex / elementIndex 从 0 开始；不要编造不存在的页或元素。' +
    '常用 op：add_slide、add_text、set_slide_text、set_slide_element、delete_text、delete_slide。' +
    '新建整套演示时：先一句话说明方案，再直接生成 8–12 页；结构为封面、目录、3–6 页正文' +
    '（含 KPI / 对比 / 里程碑）、总结与下一步。每页标题不超过 18 字，正文要点 3–5 条。' +
    '如果画布已有页面（例如问卷后生成的骨架），先读取并在现有页面上补全文字，不要重复 add_slide。' +
    '应用会在新建整套演示前先弹出需求确认（主题/对象/重点/风格），你拿到的是确认后的结果，不要重复提问。' +
    '页面背景和配色由应用主题控制，不要逐页改背景。数据不确定时使用示例数据并注明“示例”，' +
    '不要编造精确数字。用户请求：',
  sheet:
    '你正在编辑 Lightr 的表格。请先调用 sheet_get_values 读取当前工作表二维数组，' +
    '再用 sheet_apply_cells 修改。row / col 从 0 开始；不要编造不存在的行列。' +
    '常用 op：set_cell、set_range、append_row、replace_values、clear_range。' +
    '用户请求：',
}

/** 工具参数/输出展示上限，避免把整份 JSON 塞进面板 */
const MAX_TOOL_TEXT = 8000

function clampText(text: string): string {
  return text.length > MAX_TOOL_TEXT ? `${text.slice(0, MAX_TOOL_TEXT)}…` : text
}

function mapToolStatus(status?: AcpToolCallStatus): ToolCallPartData['status'] {
  switch (status) {
    case 'completed':
      return 'done'
    case 'failed':
    case 'cancelled':
      return 'error'
    default:
      return 'running'
  }
}

/** tool_call_update 的 content 是 ToolCallContent[]，只取文本段 */
function flattenToolContent(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const item of content) {
    if (!item || typeof item !== 'object') continue
    const record = item as {
      content?: { type?: string; text?: string }
      type?: string
      text?: string
    }
    const inner = record.content ?? record
    if (inner.type === 'text' && typeof inner.text === 'string') parts.push(inner.text)
  }
  return parts.join('\n').trim()
}

function summarizeRaw(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function toolPaths(update: AcpToolCallUpdate): string[] | undefined {
  const paths = (update.locations ?? [])
    .map((location) => location.path)
    .filter((path): path is string => typeof path === 'string' && path.trim() !== '')
  return paths.length > 0 ? paths : undefined
}

function lastAssistant(messages: OfficeAgentMessage[]): OfficeAgentMessage | undefined {
  const last = messages[messages.length - 1]
  return last?.role === 'assistant' ? last : undefined
}

/** 新建/更新一条工具调用；tool_call_update 可能只带部分字段，缺省保留旧值 */
function upsertToolCall(host: OfficeAgentMessage, update: AcpToolCallUpdate): ToolCallPartData {
  const id = update.toolCallId || `tool-${host.tools.length + 1}`
  const existing = host.tools.find((tool) => tool.id === id)
  if (!existing) {
    const created: ToolCallPartData = {
      type: 'tool-call',
      id,
      name: update.title?.trim() || id,
      kind: update.kind,
      input: clampText(summarizeRaw(update.rawInput)),
      status: mapToolStatus(update.status),
      paths: toolPaths(update),
    }
    host.tools.push(created)
    return created
  }
  if (update.title?.trim()) existing.name = update.title.trim()
  if (update.kind) existing.kind = update.kind
  if (update.status) existing.status = mapToolStatus(update.status)
  if (update.rawInput !== undefined) existing.input = clampText(summarizeRaw(update.rawInput))
  if (update.locations !== undefined) existing.paths = toolPaths(update)
  return existing
}

export function isOfficeAgentBusy(resourceId: string): boolean {
  return activities.value.some(
    (item) => item.source === 'office' && item.id === resourceId && item.status !== 'failed',
  )
}

export function useOfficeAgent(resourceId: string, mode: OfficeAgentMode) {
  let connId = ''
  let disposed = false
  let cancelled = false
  const engines = ref<AcpAgentInfo[]>([])
  const engineError = ref('')
  const fallback = ref<EngineWire | null>(null)
  const override = ref<EngineWire | null>(null)
  const engine = computed(() => override.value ?? officeDefault.value ?? globalDefault.value ?? fallback.value)
  const agent = computed(() => engines.value.find((item) => item.agentType === engine.value))
  const agentName = computed(() => agent.value?.name ?? (engine.value ? ENGINE_LABELS[engine.value] : '加载中…'))
  const available = computed(() => !!agent.value?.enabled && agent.value.available)
  async function loadEngines(): Promise<void> {
    engineError.value = ''
    try {
      engines.value = await engineService.list()
      fallback.value = await engineService.defaultGet()
    } catch (error) {
      engineError.value = `读取 Agent 失败：${String(error)}`
    }
  }
  onMounted(loadEngines)
  const status = ref<OfficeAgentStatus>('idle')
  const preparing = ref(false)
  const waiting = ref(false)
  const permissions = useAcpPermission()
  const questions = useAcpQuestion()
  const permission = computed(() => permissions.pending.value.find(event => event.connId === connId))
  const question = computed(() => questions.pending.value.find(event => event.connId === connId))
  const needsInput = computed(() => waiting.value || !!permission.value || !!question.value)
  const busy = computed(() => preparing.value || needsInput.value || status.value === 'generating')
  const title = { doc: '文档创作', sheet: '表格处理', slide: '演示创作' }[mode]
  watch([busy, needsInput, status], () => {
    if (disposed) return
    const state = needsInput.value ? 'waiting' : busy.value ? 'running' : status.value === 'error' ? 'failed' : 'idle'
    setOfficeActivity(state, `${title} · ${agentName.value}`, resourceId)
  }, { flush: 'sync' })
  const messages = ref<OfficeAgentMessage[]>([])
  let acpSessionId: string | null = null
  let unsubscribe: (() => void) | null = null

  unsubscribe = onUpdate((event: AcpUpdateEvent) => {
    if (!connId || event.connId !== connId || status.value !== 'generating' || cancelled) return
    const update = event.update

    // 正文与思考分开累积；思考只在折叠块里展示
    if (
      update.sessionUpdate === 'agent_message_chunk' ||
      update.sessionUpdate === 'agent_thought_chunk'
    ) {
      const text = update.content?.text ?? ''
      if (!text) return
      let host = lastAssistant(messages.value)
      if (!host) {
        host = {
          id: createId('office-msg'),
          role: 'assistant',
          content: '',
          status: 'streaming',
          tools: [],
          startedAt: Date.now(),
          durationMs: null,
        }
        messages.value.push(host)
      }
      if (update.sessionUpdate === 'agent_thought_chunk') {
        host.reasoning = (host.reasoning ?? '') + text
      } else {
        host.content += text
      }
      return
    }

    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      let host = lastAssistant(messages.value)
      if (!host) {
        host = {
          id: createId('office-msg'),
          role: 'assistant',
          content: '',
          status: 'streaming',
          tools: [],
          startedAt: Date.now(),
          durationMs: null,
        }
        messages.value.push(host)
      }
      const tool = upsertToolCall(host, update)
      const content = flattenToolContent(update.content)
      if (content) tool.result = clampText(content)
      else if (update.rawOutput !== undefined) tool.result = clampText(summarizeRaw(update.rawOutput))
    }
  })

  function disconnect(): void {
    const old = connId
    if (old) {
      permissions.cancelQueued(old)
      questions.cancelQueued(old)
    }
    connId = ''
    acpSessionId = null
    if (old) void acpService.disconnect(old).catch(() => undefined)
  }

  watch(engine, () => {
    disconnect()
    status.value = 'idle'
  }, { flush: 'sync' })

  function checkActive(): void {
    if (disposed || cancelled) throw new Error('已停止')
  }

  async function ensureSession(wire: EngineWire): Promise<string> {
    if (acpSessionId) return acpSessionId
    await initAppData()
    checkActive()
    connId = `office-agent:${resourceId}:${createId('conn')}`
    const connecting = connId
    await acpService.connect(connecting, wire)
    if (disposed) void acpService.disconnect(connecting).catch(() => undefined)
    checkActive()
    const created = await acpService.sessionNew(connId, tmpSessionDirSync())
    checkActive()
    acpSessionId = created.sessionId
    return acpSessionId
  }

  async function send(text: string, display?: string | null, sources: OfficeReference[] = []): Promise<boolean> {
    const content = text.trim()
    if (disposed || !content || status.value === 'generating') return false
    const wire = engine.value
    override.value = wire
    cancelled = false
    // display = null 表示不插入用户气泡（例如问卷生成的内部编排 prompt）
    if (display !== null) {
      messages.value.push({
        id: createId('office-msg'),
        role: 'user',
        content: display?.trim() || content,
        status: 'done',
        tools: [],
      })
    }
    messages.value.push({
      id: createId('office-msg'),
      role: 'assistant',
      agentName: agentName.value,
      sources: sources.map(({ label }) => label),
      content: '',
      status: 'streaming',
      tools: [],
      startedAt: Date.now(),
      durationMs: null,
    })
    status.value = 'generating'
    try {
      if (!wire || !available.value) throw new Error('当前 Agent 不可用，请切换或重新检测')
      const references = await officeReferencePrompt(sources)
      checkActive()
      // 带引用的请求不复用普通会话，后续请求也不能借会话历史读到已移除的引用。
      if (references) disconnect()
      const sessionId = await ensureSession(wire)
      checkActive()
      const instruction = wire === 'lightr_agent' ? SYSTEM_PROMPTS[mode]
        : '你只能提供文字建议，无法直接读写当前 Office 文件。不要使用文件系统或其他工具。用户要求：'
      await acpService.prompt(connId, sessionId, `${instruction}${content}${references}`)
      checkActive()
      const last = messages.value[messages.value.length - 1]
      if (last?.role === 'assistant') {
        last.status = 'done'
        last.durationMs = Date.now() - (last.startedAt ?? Date.now())
        if (!last.content) last.content = '（Agent 未返回文本）'
      }
      status.value = 'ready'
      return true
    } catch (error) {
      disconnect()
      const last = messages.value[messages.value.length - 1]
      if (last?.role === 'assistant') {
        last.status = cancelled ? 'done' : 'error'
        last.durationMs = Date.now() - (last.startedAt ?? Date.now())
        last.content = cancelled ? `${last.content}\n已停止` : `发送失败：${error instanceof Error ? error.message : String(error)}`
      }
      status.value = cancelled ? 'idle' : 'error'
      return false
    } finally {
      if (sources.length) disconnect()
    }
  }

  async function stop(): Promise<void> {
    if (status.value !== 'generating') return
    cancelled = true
    permissions.cancelQueued(connId)
    questions.cancelQueued(connId)
    if (!acpSessionId) return
    await acpService.cancel(connId, acpSessionId).catch(() => undefined)
  }

  onBeforeUnmount(() => {
    disposed = true
    setOfficeActivity('idle', title, resourceId)
    unsubscribe?.()
    unsubscribe = null
    disconnect()
  })

  return {
    status, messages, send, stop, preparing, waiting, busy, permission, question,
    engine, engines, override, available, agentName, loadEngines, engineError,
  }
}
