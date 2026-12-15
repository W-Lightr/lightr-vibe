// Office 窗口专用的 Lightr Agent 会话：独立 connId，不依赖主窗口的 session store。
// why: Office 是独立 WebView；这里直接使用 acpService 的底层能力，
// 通过 lightr-office MCP 读写主进程注册的文档 JSON。
import { onBeforeUnmount, ref } from 'vue'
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

export function useOfficeAgent(mode: OfficeAgentMode = 'doc') {
  const connId = createId('office-agent')
  const status = ref<OfficeAgentStatus>('idle')
  const messages = ref<OfficeAgentMessage[]>([])
  let acpSessionId: string | null = null
  let unsubscribe: (() => void) | null = null

  unsubscribe = onUpdate((event: AcpUpdateEvent) => {
    if (event.connId !== connId) return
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

  async function ensureSession(): Promise<string> {
    if (acpSessionId) return acpSessionId
    // 首次发送时正在生成：连接/建会话不能把 generating 覆盖成 connecting/ready，
    // 否则第一轮消息全程没有工作动画（第二次因为会话已存在才正常）。
    const generating = status.value === 'generating'
    if (!generating) status.value = 'connecting'
    await initAppData()
    await acpService.connect(connId, 'lightr_agent')
    const created = await acpService.sessionNew(connId, tmpSessionDirSync())
    acpSessionId = created.sessionId
    if (!generating) status.value = 'ready'
    return acpSessionId
  }

  async function send(text: string, display?: string | null): Promise<void> {
    const content = text.trim()
    if (!content || status.value === 'generating') return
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
      content: '',
      status: 'streaming',
      tools: [],
      startedAt: Date.now(),
      durationMs: null,
    })
    status.value = 'generating'
    try {
      const sessionId = await ensureSession()
      // 建会话期间可能被状态覆盖，请求前显式回到 generating，保证首轮动画
      status.value = 'generating'
      await acpService.prompt(connId, sessionId, `${SYSTEM_PROMPTS[mode]}${content}`)
      const last = messages.value[messages.value.length - 1]
      if (last?.role === 'assistant') {
        last.status = 'done'
        last.durationMs = Date.now() - (last.startedAt ?? Date.now())
        if (!last.content) last.content = '（Agent 未返回文本）'
      }
      status.value = 'ready'
    } catch (error) {
      const last = messages.value[messages.value.length - 1]
      if (last?.role === 'assistant') {
        last.status = 'error'
        last.durationMs = Date.now() - (last.startedAt ?? Date.now())
        last.content = `发送失败：${error instanceof Error ? error.message : String(error)}`
      }
      status.value = 'error'
    }
  }

  async function stop(): Promise<void> {
    if (!acpSessionId || status.value !== 'generating') return
    await acpService.cancel(connId, acpSessionId).catch(() => undefined)
  }

  onBeforeUnmount(() => {
    unsubscribe?.()
    unsubscribe = null
    void acpService.disconnect(connId).catch(() => undefined)
  })

  return { status, messages, send, stop }
}
