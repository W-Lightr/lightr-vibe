// 内置 Lightr Agent（goose-acp）设置域类型。
// 与 Rust `lightr_agent::LightrAgentSettings` 的 camelCase 序列化契约一致。

export interface LightrAgentSettings {
  /** provider 名称（goose 的 GOOSE_PROVIDER，如 openai / anthropic / ollama） */
  provider: string
  /** 模型名（GOOSE_MODEL） */
  model: string
  /** API Key（GOOSE_PROVIDER__API_KEY）；仅保存在应用命名空间 */
  apiKey: string
  /** 自定义网关地址（GOOSE_PROVIDER__HOST）；为空则用 provider 默认 */
  baseUrl: string
}

/** 全新设置的空值（不要复用同一对象引用）。 */
export function emptyLightrAgentSettings(): LightrAgentSettings {
  return { provider: '', model: '', apiKey: '', baseUrl: '' }
}
