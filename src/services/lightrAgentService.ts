// 内置 Lightr Agent 设置服务：唯一 invoke 入口（tauri-bridge spec §2 边界）。
// 浏览器 dev 走 lightrAgentMock；组件/页面不得直接 invoke。

import { invoke } from '@tauri-apps/api/core'
import type {
  LightrAgentSettings,
  LightrCompletion,
  LightrCompletionRequest,
  LightrRemoteModel,
} from '../types/lightrAgent'
import type { ExecutionMode } from '../types/session'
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

  /**
   * 一次性补全（非流式）。浏览器预览没有可用模型，直接报错，由调用方回退本地模板。
   */
  async complete(request: LightrCompletionRequest): Promise<LightrCompletion> {
    if (!isTauri()) throw new Error('一次性生成需要在桌面端使用')
    return invoke<LightrCompletion>('lightr_agent_complete', {
      system: request.system,
      prompt: request.prompt,
      maxTokens: request.maxTokens ?? null,
      temperature: request.temperature ?? null,
      images: request.images ?? null,
      allowImages: request.allowImages ?? null,
    })
  },

  /** 用户可见的短技能目录（Rust 侧会确保存在） */
  async skillsDir(): Promise<string> {
    if (!isTauri()) return '~/.lightr-vibe/lightr-vibe/skills (mock)'
    return invoke<string>('lightr_agent_skills_dir')
  },

  /** 同步 UI 执行模式到所有活跃内置引擎会话（goose GOOSE_MODE）。 */
  async setApprovalMode(mode: ExecutionMode): Promise<void> {
    if (!isTauri()) return
    await invoke('lightr_set_approval_mode', { mode })
  },

  /** 同步指定内置会话的执行模式：建连时连接尚未登记完成，需显式传 connId。 */
  async setApprovalModeForSession(connId: string, mode: ExecutionMode): Promise<void> {
    if (!isTauri()) return
    await invoke('lightr_set_approval_mode_for_session', { connId, mode })
  },
}
