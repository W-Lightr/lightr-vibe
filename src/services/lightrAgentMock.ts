// 浏览器 dev 环境的内置 Agent 设置 mock（内存态，刷新即重置）。
// 与 Rust 命令返回结构一致，供 LightrAgentDetail 在非 Tauri 下走通表单流程。

import type { LightrAgentSettings } from '../types/lightrAgent'
import { emptyLightrAgentSettings } from '../types/lightrAgent'

let mockSettings: LightrAgentSettings = {
  ...emptyLightrAgentSettings(),
  provider: 'openai',
  model: 'gpt-5-mini',
}

export function mockGetSettings(): LightrAgentSettings {
  return { ...mockSettings }
}

export function mockSetSettings(settings: LightrAgentSettings): void {
  mockSettings = { ...settings }
}
