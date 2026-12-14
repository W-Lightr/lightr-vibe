// Office 窗口专用的 Lightr Agent 会话：独立 connId，不依赖主窗口的 session store。
// why: Office 是独立 WebView；这里直接使用 acpService 的底层能力，
// 通过 lightr-office MCP 读写主进程注册的文档 JSON。
import { onBeforeUnmount, ref } from 'vue'
import { acpService } from '../services/acpService'
import { onUpdate } from '../services/acpEvents'
import { initAppData, tmpSessionDirSync } from '../utils/appData'
import { createId } from '../utils/id'
import type { AcpUpdateEvent } from '../types/acp'

export type OfficeAgentStatus = 'idle' | 'connecting' | 'ready' | 'generating' | 'error'
export type OfficeAgentMode = 'doc' | 'slide' | 'sheet'

export interface OfficeAgentMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  status: 'streaming' | 'done' | 'error'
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
    '页面背景和配色由应用主题控制，不要逐页改背景。数据不确定时使用示例数据并注明“示例”，' +
    '不要编造精确数字。用户请求：',
  sheet:
    '你正在编辑 Lightr 的表格。请先调用 sheet_get_values 读取当前工作表二维数组，' +
    '再用 sheet_apply_cells 修改。row / col 从 0 开始；不要编造不存在的行列。' +
    '常用 op：set_cell、set_range、append_row、replace_values、clear_range。' +
    '用户请求：',
}

export function useOfficeAgent(mode: OfficeAgentMode = 'doc') {
  const connId = createId('office-agent')
  const status = ref<OfficeAgentStatus>('idle')
  const messages = ref<OfficeAgentMessage[]>([])
  const toolStatus = ref('')
  let acpSessionId: string | null = null
  let unsubscribe: (() => void) | null = null

  unsubscribe = onUpdate((event: AcpUpdateEvent) => {
    if (event.connId !== connId) return
    const update = event.update
    if (update.sessionUpdate === 'agent_message_chunk') {
      const text = update.content?.text ?? ''
      if (!text) return
      const last = messages.value[messages.value.length - 1]
      if (last?.role === 'assistant' && last.status === 'streaming') {
        last.content += text
      } else {
        messages.value.push({
          id: createId('office-msg'),
          role: 'assistant',
          content: text,
          status: 'streaming',
        })
      }
      return
    }
    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      if (update.title) toolStatus.value = update.title
      if (update.status === 'completed' || update.status === 'failed') toolStatus.value = ''
    }
  })

  async function ensureSession(): Promise<string> {
    if (acpSessionId) return acpSessionId
    status.value = 'connecting'
    await initAppData()
    await acpService.connect(connId, 'lightr_agent')
    const created = await acpService.sessionNew(connId, tmpSessionDirSync())
    acpSessionId = created.sessionId
    status.value = 'ready'
    return acpSessionId
  }

  async function send(text: string): Promise<void> {
    const content = text.trim()
    if (!content || status.value === 'generating') return
    messages.value.push({
      id: createId('office-msg'),
      role: 'user',
      content,
      status: 'done',
    })
    messages.value.push({
      id: createId('office-msg'),
      role: 'assistant',
      content: '',
      status: 'streaming',
    })
    status.value = 'generating'
    toolStatus.value = ''
    try {
      const sessionId = await ensureSession()
      const result = await acpService.prompt(connId, sessionId, `${SYSTEM_PROMPTS[mode]}${content}`)
      const last = messages.value[messages.value.length - 1]
      if (last?.role === 'assistant') {
        last.status = result.stopReason === 'cancelled' ? 'done' : 'done'
        if (!last.content) last.content = '（Agent 未返回文本）'
      }
      status.value = 'ready'
    } catch (error) {
      const last = messages.value[messages.value.length - 1]
      if (last?.role === 'assistant') {
        last.status = 'error'
        last.content = `发送失败：${error instanceof Error ? error.message : String(error)}`
      }
      status.value = 'error'
    } finally {
      toolStatus.value = ''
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

  return { status, messages, toolStatus, send, stop }
}
