/** 渠道摘要永不返回密钥。能力是显式白名单，供兼容网关裁剪请求字段。 */
export interface Channel {
  id: string
  name: string
  baseUrl: string
  models: string[]
  model: string
  enabled: boolean
  isDefault: boolean
  hasKey: boolean
  capabilities: string[]
}

export interface ImageSettings {
  agentToolsEnabled: boolean
}

export interface Input {
  id: string
  channelId: string
  model: string
  prompt: string
  size?: string
  quality?: string
  n?: number
  outputFormat?: string
  background?: string
  /** 只用于本次编辑，不写入历史元数据。 */
  reference?: string
}

export interface Artwork {
  id: string
  path: string
  favorite: boolean
}

/** 对话中只保存受控作品 ID，渲染时再由 Rust 校验并读取图片。 */
export interface ArtworkRef {
  id: string
}

export interface Job extends Omit<Input, 'reference'> {
  channelName: string
  createdAt: number
  source: 'agent' | 'studio'
  status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'partial' | 'interrupted'
  error?: string
  images: Artwork[]
}
