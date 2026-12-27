// 内置 Lightr Agent（goose-acp）设置域类型。
// 与 Rust `lightr_agent::LightrAgentSettings` 的 camelCase 序列化契约一致。

/** 单个模型的可编辑配置（窗口/输出留空 = 不覆盖上游默认）。 */
export interface LightrModelSettings {
  /** 上游模型 id（也是 goose 的 GOOSE_MODEL） */
  id: string
  /** 上下文窗口（tokens） */
  contextWindow?: number | null
  /** 单次最大输出（tokens） */
  maxTokens?: number | null
  /** 该模型是否接受图片输入。null/缺省 = 交给 goose 的模型目录判断；
   *  true = 显式声明支持（自定义网关模型不在目录里时用） */
  supportsVision?: boolean | null
}

export interface LightrAgentSettings {
  /** provider 名称（goose 的 GOOSE_PROVIDER，如 openai / anthropic / ollama） */
  provider: string
  /** 当前选中模型（models 里的 id） */
  model: string
  /** API Key（GOOSE_PROVIDER__API_KEY）；仅保存在应用命名空间 */
  apiKey: string
  /** 自定义网关地址（GOOSE_PROVIDER__HOST）；为空则用 provider 默认 */
  baseUrl: string
  /** 用户添加的模型（可多个） */
  models: LightrModelSettings[]
}

/** 上游 `/models` 返回的模型（用于设置卡的“从上游拉取”列表）。 */
export interface LightrRemoteModel {
  id: string
  /** 上游若返回了窗口/输出信息就带上（多数网关没有） */
  contextWindow?: number | null
  maxTokens?: number | null
}

/** 一次性补全请求（Office 生成大纲/DeckSpec 等）。 */
export interface LightrCompletionRequest {
  system: string
  prompt: string
  maxTokens?: number
  temperature?: number
  /** 可选本地渲染截图 dataURL（仅 PNG/JPEG）。只有显式 allowImages=true 且模型 supportsVision=true 才会外发 */
  images?: string[]
  /** 用户显式授权截图外发给当前视觉模型；默认 false */
  allowImages?: boolean
}

/** 一次性补全结果。 */
export interface LightrCompletion {
  text: string
  model: string
  provider: string
}

/** 全新设置的空值（不要复用同一对象引用）。 */
export function emptyLightrAgentSettings(): LightrAgentSettings {
  return { provider: '', model: '', apiKey: '', baseUrl: '', models: [] }
}
