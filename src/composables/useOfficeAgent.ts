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
import { createOfficeRecovery } from './officeRecovery'
import { initAppData, tmpSessionDirSync } from '../utils/appData'
import { createId } from '../utils/id'
import { parseCompaction } from '../utils/compaction'
import type { AcpToolCallStatus, AcpToolCallUpdate, AcpUpdateEvent } from '../types/acp'
import type { ToolCallPartData } from '../types/contentPart'

export type OfficeAgentStatus = 'idle' | 'connecting' | 'ready' | 'generating' | 'error'
export type OfficeAgentMode = 'doc' | 'slide' | 'sheet'

export interface OfficeAgentMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  error?: string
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
    '你正在编辑 Lightr 的 Office 文档。请先调用 office_get_document 读取当前文档片段（block 索引 + 文本；' +
    '默认 40 块 / 8000 字，长文档用 {from,count} 分页继续读），再用 office_apply_ops 做结构化修改。' +
    'office_apply_ops 只返回改动摘要与大纲，不要期待它回传全文。优先使用块索引定位；不要编造不存在的块。' +
    '新写短文可用 replace_document。大型任务先按模块梳理，再按章节分批写入并核对进度，不要等全部分析完才写入。' +
    '改已有段落/标题的字体、字号、颜色、对齐用 set_block_format（index 为顶层块下标），' +
    '斜体/下划线/删除线/高亮/上下标/行距/缩进/首行缩进也用 set_block_format，不要用 replace_paragraph 重写（会丢原格式与其他属性）。' +
    'fontFamily 可传单个字体名（如 "宋体"）或 CSS 字体栈；fontSize 形如 "12pt"；color 形如 "#333333"；textAlign 为 left/center/right/justify。' +
    '文首标题用 heading(level=1, academicRole="title")，' +
    '各级章节标题用 heading(level=1/2/3, academicRole="h1"/"h2"/"h3")，正文用 paragraph。' +
    '这些属性写在 attrs 中。默认论文格式由编辑器应用，不要用空格缩进。局部修改保留原有格式。' +
    '除非用户要求纯文字，设计文档、调研报告和方案中的同类条目或对比数据应使用可编辑的原生表格。' +
    '例如详细设计用模块职责表、接口参数表、数据字典；用段落解释设计依据和流程，不要逐行复述表格。' +
    '调用 office_apply_ops 插表，示例：{"op":"insert_table","headers":["模块","职责"],"rows":[["模块名","主要职责"]]}。' +
    '示例仅说明结构，请使用真实内容。index 为当前顶层块的插入位置，省略则追加；表格占一个块，连续操作按更新后的位置计算。' +
    '表格样式（斑马纹、表头底纹）用 set_table_style：{"op":"set_table_style","index":N,"zebra":true,"fill":"F7F7F7","headerFill":"EDEDED"}，clear:true 清除；单个单元格用 set_table_cell_style {index,row,col,fill}。' +
    '块顺序用 delete_block / move_block；表格增删行列用 insert_table_row/delete_table_row/insert_table_column/delete_table_column，单元格对齐与列宽用 set_table_cell_align / set_table_column_widths。' +
    '插入/替换段落可以用 runs 表达局部加粗/斜体/颜色/链接；链接用 set_link/remove_link，图片用 insert_image/delete_image/resize_image，列表用 set_list（from/to/type），分页符用 insert_page_break。' +
    '页面设置（页边距/纸张/方向）用 set_page_setup（twips，A4 宽 11906 高 16838）。' +
    '表格合并/拆分用 merge_table_cells / split_table_cell（首发列+行列数），图片对齐用 set_image_align；按关键字找块用 office_get_document 的 query 参数。' +
    '页眉页脚用 set_header_text / set_footer_text（编辑器实时显示，空字符串清除）。' +
    '脚注/批注/修订这类 docx 内容用 set_note_text / accept_revisions / reject_revisions 入队，导出「保真副本」时统一写入；clear_source_ops 清空队列。' +
    '图片环绕用 set_image_wrap（left/right 浮动，文字绕图；导出 Word 时按内联近似）。' +
    '先核对已有表格，避免重复插入。不要把 Markdown 管道表格写进段落，不要编造数据、图片链接或占位图。' +
    '用户请求：',
  slide:
    '你正在编辑 Lightr 的演示文稿。请先调用 slide_get 读取当前 slides JSON（含稳定页 id、elements、updatedAt、revision、design 与 pendingDesignRequests）。' +
    '精确修改已有文字优先直接用 slide_apply_ops 的 set_slide_text {slideIndex,elementIndex,text} 或 set_slide_element（patch 支持 text/fontSize/fill/x/y/width）；也可用 add_text/delete_text/delete_slide。slideIndex/elementIndex 从 0 开始，不要编造不存在的页或元素。' +
    '【新增页统一创作流程】普通 add_slide {title,instruction?,index?,afterSlideId?,operationId?} 不带 blank:true 时会接入演示创作面板的大纲与设计流程，不会立即建空页；返回 delegated:true 表示已委派，绝对不要重复 add_slide，也不要对尚未生成的页面调用 add_text 或假设页码。' +
    '只有用户明确要求“插入空白页/空白幻灯片”时才给 add_slide 传 blank:true（可加 index 指定插入位置）。非空白 add_slide 不要与 add_text 等 op 混在同一批次。' +
    '如果你已经完整设计好 SlidePage 原生对象并获授权直接写入，可用 slide_apply_pages（mode: append/insert/replace、operationId 幂等键、expectedRevision、目标页稳定 ID 与邻接 ID），不要绕过确认流程用 replace_deck 改单页。' +
    '图片编辑每次单独提交一个 op，带 slideIndex、slideId 和 expectedUpdatedAt（slide_get 的 updatedAt）。' +
    '同文稿复用已有图片用 add_slide_image（sourceImageId、x、y、width、height，在 960×540 内避开正文），' +
    '替换用 replace_slide_image（imageId、sourceImageId），删除用 delete_slide_image（imageId）。' +
    '不要用 replace_deck 改图或做单页修改。新增外部素材请提示用户使用对话配图入口。' +
    '尊重已经确认的大纲、样页、文稿 design 主题和用户手动修改。数据不确定时注明“待补充”或明确标为示例，不要编造精确数字。用户请求：',
  sheet:
    '你正在编辑 Lightr 的表格。请先调用 sheet_get_values 读取当前工作表二维数组，' +
    '再用 sheet_apply_cells 修改。大表按区域分批处理并核对已写入范围。row / col 从 0 开始；不要编造不存在的行列。' +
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
  const recovery = createOfficeRecovery()
  const canContinue = ref(false)
  let acceptingUpdates = false
  let acpSessionId: string | null = null
  let unsubscribe: (() => void) | null = null
  let lastCompactionAt = 0

  unsubscribe = onUpdate((event: AcpUpdateEvent) => {
    // session/load 会重放历史。只把当前 prompt 的增量写入本轮气泡。
    if (!acceptingUpdates || event.connId !== connId || cancelled) return
    if (event.sessionId && event.sessionId !== acpSessionId) return
    const update = event.update

    // CLI 自动压缩上下文：插一条系统分隔消息（重复上报 1.5s 内去重）
    const compaction = parseCompaction(update, event.meta)
    if (compaction) {
      const now = Date.now()
      if (now - lastCompactionAt > 1500) {
        lastCompactionAt = now
        // Keep the streaming assistant last so compaction cannot split a selection reply.
        messages.value.splice(messages.value.length - 1, 0, {
          id: createId('office-msg'),
          role: 'system',
          content: compaction.detail
            ? `上下文已压缩（${compaction.detail}）`
            : '上下文已压缩，早期消息已归档为摘要',
          status: 'done',
          tools: [],
        })
      }
      if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') return
    }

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

  function disconnect(keepSession = false): void {
    const old = connId
    if (old) {
      permissions.cancelQueued(old)
      questions.cancelQueued(old)
    }
    connId = ''
    acceptingUpdates = false
    if (!keepSession) {
      acpSessionId = null
      recovery.clear()
      canContinue.value = false
    }
    if (old) void acpService.disconnect(old).catch(() => undefined)
  }

  watch(engine, () => {
    disconnect()
    status.value = 'idle'
  }, { flush: 'sync' })

  function checkActive(): void {
    if (disposed || cancelled) throw new Error('已停止')
  }

  async function ensureSession(wire: EngineWire) {
    if (connId && acpSessionId) {
      const live = await acpService.status(connId).catch(() => null)
      checkActive()
      if (live?.status === 'ready') return { sessionId: acpSessionId, fresh: false }
      disconnect(true)
    }
    await initAppData()
    checkActive()
    connId = `office-agent:${resourceId}:${createId('conn')}`
    const connecting = connId
    await acpService.connect(connecting, wire)
    if (disposed) void acpService.disconnect(connecting).catch(() => undefined)
    checkActive()
    const cwd = tmpSessionDirSync()
    if (acpSessionId) {
      const restored = await acpService.sessionLoad(connecting, acpSessionId, cwd).catch(() => null)
      checkActive()
      if (restored) {
        acpSessionId = restored.sessionId
        return { sessionId: acpSessionId, fresh: false }
      }
    }
    const created = await acpService.sessionNew(connecting, cwd)
    checkActive()
    acpSessionId = created.sessionId
    return { sessionId: acpSessionId, fresh: true }
  }

  async function send(
    text: string,
    display?: string | null,
    sources: OfficeReference[] = [],
    applySelection?: (reply: string) => string,
  ): Promise<boolean> {
    const content = text.trim()
    if (disposed || !content || status.value === 'generating') return false
    const wire = engine.value
    override.value = wire
    cancelled = false
    canContinue.value = false
    const isolated = sources.length > 0
    if (isolated) disconnect()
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
      const { sessionId, fresh } = await ensureSession(wire)
      checkActive()
      const instruction = applySelection ? '' : wire === 'lightr_agent' ? SYSTEM_PROMPTS[mode]
        : '你只能提供文字建议，无法直接读写当前 Office 文件。不要使用文件系统或其他工具。用户要求：'
      const context = applySelection ? '' : recovery.context(content, fresh, wire === 'lightr_agent')
      acceptingUpdates = true
      const result = await acpService.prompt(connId, sessionId, `${instruction}${context}${content}${references}`)
      checkActive()
      acceptingUpdates = false
      const last = messages.value[messages.value.length - 1]
      if (last?.role === 'assistant') {
        if (applySelection) {
          try {
            if (result?.stopReason !== 'end_turn' || !last.content.trim() || last.tools.length) {
              throw new Error('未收到完整的纯文本回复，未自动替换选区')
            }
            last.content = applySelection(last.content)
          } catch (error) {
            last.status = 'error'
            last.error = error instanceof Error ? error.message : String(error)
            last.durationMs = Date.now() - (last.startedAt ?? Date.now())
            status.value = 'ready'
            return false
          }
        }
        if (!isolated) recovery.record(content, last.content, last.tools, false)
        last.status = 'done'
        last.durationMs = Date.now() - (last.startedAt ?? Date.now())
        if (!last.content) last.content = '（Agent 未返回文本）'
      }
      status.value = 'ready'
      return true
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      const recoverable = !cancelled && !disposed && !isolated && !!wire && engine.value === wire
      if (!recoverable) disconnect(!!applySelection && cancelled && !disposed && engine.value === wire)
      else if (!acpSessionId || /^(?:acp-dead:|timeout:)/i.test(detail)) disconnect(true)
      else if (/session (?:not found|does not exist|expired)|unknown session|invalid session|会话不存在/i.test(detail)) {
        disconnect(true)
        acpSessionId = null
      }
      const last = messages.value[messages.value.length - 1]
      if (last?.role === 'assistant') {
        if (recoverable && !applySelection) {
          recovery.record(content, last.content, last.tools, true)
          canContinue.value = true
        }
        last.status = cancelled ? 'done' : 'error'
        last.durationMs = Date.now() - (last.startedAt ?? Date.now())
        if (cancelled) last.content += '\n已停止'
        else last.error = /\b524\b/.test(detail) ? '模型服务响应超时（524）' : `发送失败：${detail}`
      }
      status.value = cancelled ? 'idle' : 'error'
      return false
    } finally {
      acceptingUpdates = false
      if (isolated) disconnect()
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
    status, messages, send, stop, preparing, waiting, busy, permission, question, canContinue,
    engine, engines, override, available, agentName, loadEngines, engineError,
  }
}
