// 内置 Lightr Agent 设置服务：唯一 invoke 入口（tauri-bridge spec §2 边界）。
// 浏览器 dev 走 lightrAgentMock；组件/页面不得直接 invoke。

import { invoke } from '@tauri-apps/api/core'
import type { LightrAgentSettings, LightrRemoteModel } from '../types/lightrAgent'
import { isTauri } from '../utils/isTauri'
import { mockFetchModels, mockGetSettings, mockSetSettings } from './lightrAgentMock'

export const lightrAgentService = {
  async get(): Promise<LightrAgentSettings> {
    if (!isTauri()) return mockGetSettings()
    return invoke<LightrAgentSettings>('lightr_agent_settings_get')
  },

  async set(settings: LightrAgentSettings): Promise<void> {
    if (!isTauri()) {
      mockSetSettings(settings)
      return
    }
    await invoke('lightr_agent_settings_set', { settings })
  },

  /** 从 OpenAI 兼容上游拉取模型列表（`GET <base>/v1/models`）。 */
  async fetchModels(baseUrl: string, apiKey: string): Promise<LightrRemoteModel[]> {
    if (!isTauri()) return mockFetchModels()
    return invoke<LightrRemoteModel[]>('lightr_agent_models_fetch', { baseUrl, apiKey })
  },

  /** 用户可见的短技能目录（Rust 侧会确保存在） */
  async skillsDir(): Promise<string> {
    if (!isTauri()) return '~/.lightr-vibe/lightr-vibe/skills (mock)'
    return invoke<string>('lightr_agent_skills_dir')
  },
}
