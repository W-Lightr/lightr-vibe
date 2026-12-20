// 会话与消息的核心数据模型

import type { AcpAvailableCommand, AcpConfigOption, AcpPlanEntry } from './acp'
import type { EngineWire } from './engine'
import type { ArtworkRef } from './imageStudio'
import type { SkillReference } from './skills'

export type MessageReference =
  | ({ kind: 'skill' } & SkillReference)
  | { kind: 'file'; name: string; path: string }
  | { kind: 'command'; name: string }

export type MessageRole = 'user' | 'assistant'
/**
 * 消息形态：正文 / 思考 / 错误 / **AI 提问的问答结果**。
 *
 * `ask` 是本地回填的消息（用户作答后写入），内容形如
 * 「AI 提问：xxx\n我的回答：yyy」，渲染层据此画成卡片而不是普通正文。
 */
export type MessageType = 'text' | 'thinking' | 'error' | 'ask' | 'compaction'
export type MessageStatus = 'pending' | 'streaming' | 'done' | 'stopped' | 'error'
export type SessionStatus = 'idle' | 'generating' | 'error'
export type ExecutionMode = 'auto' | 'confirm' | 'plan'

/** 错误消息卡类别：决定文案与「去设置」按钮（PRD R4）。
 *  'empty' = agent 报成功（end_turn）但本 turn 零内容：静默失败推断（D2，PRD R1）。 */
export type MessageErrorKind = 'dead' | 'auth' | 'timeout' | 'generic' | 'empty'

export interface ToolCall {
  id: string
  name: string
  input: string
  result?: string
  status: 'running' | 'done' | 'error'
  /**
   * ACP 的工具类别（`read` / `edit` / `execute` / `search` …）。
   *
   * 这是**结构化**的分类依据，比从 `name` 猜关键词可靠得多；老消息没有这个
   * 字段，消费方需要回退到关键词推断。
   */
  kind?: string
  /** 工具涉及的文件路径（ACP `locations[].path`），用于「文件变更」卡片 */
  paths?: string[]
  /** 生图工具产出的本地作品引用；不保存任意 URL 或文件路径 */
  artworks?: ArtworkRef[]
}

export interface TokenUsage {
  input: number
  output: number
  total: number
  /** 上下文窗口容量（token） */
  contextWindow: number
  /** 缓存读取 token（opencode usage.cachedReadTokens，缺省 0） */
  cachedRead: number
  /** 缓存写入 token（opencode usage.cachedWriteTokens，缺省 0） */
  cachedWrite: number
}

/** 用户消息里的图片附件（粘贴截图 / 选择图片文件）。
 *  dataUrl 直接内联在消息 JSON 里：消息落盘即带图，重开标签无需额外读文件；
 *  过大的图片在入列前会被压缩（见 utils/imageAttachments.ts）。 */
export interface MessageImage {
  id: string
  /** 文件名（粘贴的截图没有文件名时给默认名） */
  name: string
  /** image/png / image/jpeg …（与 dataUrl 的前缀一致） */
  mime: string
  /** data:image/png;base64,... */
  dataUrl: string
}

export interface Message {
  id: string
  sessionId: string
  role: MessageRole
  type: MessageType
  content: string
  /** 用户消息附带的图片（按选择顺序）；无图缺省 */
  images?: MessageImage[]
  references?: MessageReference[]
  status: MessageStatus
  createdAt: number
  /** 同一次问答轮次的关联 ID（用户消息 / 执行过程 / 助手回复共享） */
  turnId?: string
  toolCalls?: ToolCall[]
  /** 错误消息类别（type === 'error' 时有意义）：决定文案与「去设置」按钮 */
  errorKind?: MessageErrorKind
}

export type SessionKind = 'folder' | 'tmp'

/** 可重试错误状态（session_info_update 的 `_meta`）：渲染重试横幅，非失败卡（AC5）。
 *  均 in-memory，不落盘（重试是瞬态过程）。 */
export interface SessionRetryState {
  /** 第几次重试（agent 上报；缺省 undefined） */
  attempt?: number
  /** 错误摘要（可能缺省） */
  message?: string
  /** 下次重试时间戳（ms；opencode nextRetryAt，缺省 undefined） */
  nextRetryAt?: number
}

/** 新建会话的目标：绑定已有文件夹 / 临时会话（延迟入列，PRD R2/D5）。
 * 来源 = 新建弹窗的文件夹下拉；文件夹内新建不走弹窗，直接构造 folder target。 */
export type NewSessionTarget = { kind: 'folder'; projectId: string } | { kind: 'tmp' }

export interface Session {
  id: string
  title: string
  model: string
  status: SessionStatus
  createdAt: number
  updatedAt: number
  gitBranch: string
  extensionId: string
  tokenUsage: TokenUsage
  messages: Message[]
  /** 会话绑定的引擎 wire 标识（创建时确定，会话内不切换）；旧数据缺省 open_code */
  engineId: EngineWire
  /** 会话类型：文件夹会话 / 临时聊天会话 */
  kind: SessionKind
  /** 普通用户会话 / broker 创建的子代理会话；旧数据缺失按 user 处理。 */
  origin?: 'user' | 'delegation'
  /** delegated 子会话的父本地 Session id；普通会话无此字段。 */
  parentSessionId?: string
  /** 所属项目（工作区）；临时会话无项目 */
  projectId?: string
  /** 临时会话的落盘路径（~/.lightr-vibe/lightr-vibe/tmpsession） */
  storagePath?: string
  /** 对应的 ACP 会话 ID（session/new 返回）；未建连时为 undefined */
  acpSessionId?: string
  /** ACP 会话工作目录（项目 rootPath 或 tmpsession 目录） */
  cwd?: string
  /** session/new 返回的会话级配置项（model/mode select）；MessageComposer 消费 */
  configOptions?: AcpConfigOption[]
  /** agent 主动推送的计划清单（plan update，整体覆盖）；PlanCard 消费 */
  planEntries?: AcpPlanEntry[]
  /** 可重试错误状态（重试横幅数据源）；非重试中为 undefined */
  retryState?: SessionRetryState
  /** agent 可用命令列表（available_commands_update）；供 `/` 菜单/面板（AC7） */
  availableCommands?: AcpAvailableCommand[]
  /** 当前模式 id（current_mode_update）；对齐 mode config option（AC7） */
  currentModeId?: string
  /** ACP 会话 mode（D3：仅记录不暴露 UI，恒 build） */
  mode?: string
  /** 用户选定的思考强度（effort option 的 value）。
   *  `session/new` / `session/load` 每次都返回 default，故单独记住并在建连后回放，
   *  避免「建连前选的强度」被静默重置。仅内存态，不落索引（SessionIndexEntry 无此字段）。 */
  preferredEffort?: string
  /** 消息是否已从磁盘懒加载（索引恢复后打开标签才读，design §4） */
  messagesLoaded?: boolean
}

/** 中央工作区打开的标签：首页、会话或文件编辑标签 */
export interface OpenTab {
  id: string
  kind: 'home' | 'session' | 'file'
  sessionId?: string
  filePath?: string
  fileName?: string
  projectId?: string
}

/** 工作区 UI 状态（布局 / 标签 / 选择项） */
export interface WorkspaceState {
  activeSessionId: string | null
  openSessionIds: string[]
  sidebarVisible: boolean
  inspectorVisible: boolean
  selectedModel: string
  executionMode: ExecutionMode
  generatingSessionIds: string[]
}
