// 浏览器 dev 环境的内置 Agent 设置 mock（内存态，刷新即重置）。
// 与 Rust 命令返回结构一致，供 LightrAgentDetail 在非 Tauri 下走通表单流程。

import type { LightrAgentSettings, LightrRemoteModel } from '../types/lightrAgent'
import { emptyLightrAgentSettings } from '../types/lightrAgent'

let mockSettings: LightrAgentSettings = {
  ...emptyLightrAgentSettings(),
  provider: 'openai',
  model: 'coder390',
  baseUrl: 'https://api.lightr.cn',
  models: [
    { id: 'coder390', contextWindow: 230000, maxTokens: 32000 },
    { id: 'glm-5', contextWindow: 200000, maxTokens: 16000, supportsVision: true },
  ],
}

export function mockGetSettings(): LightrAgentSettings {
  return { ...mockSettings, models: mockSettings.models.map((m) => ({ ...m })) }
}

export function mockSetSettings(settings: LightrAgentSettings): void {
  mockSettings = { ...settings, models: settings.models.map((m) => ({ ...m })) }
}

/** 模拟上游 `/models`：只给 id，不保证窗口信息（与真实网关一致）。 */
export function mockFetchModels(): LightrRemoteModel[] {
  return [
    { id: 'coder390' },
    { id: 'glm-5' },
    { id: 'deepseek-v4.1-flash', contextWindow: 1000000 },
    { id: 'kimi-k2.5', contextWindow: 256000 },
  ]
}
