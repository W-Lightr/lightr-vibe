// 内置技能 / 调试信息服务层：builtin_tools_* / app_debug_info 的唯一 invoke 入口。
// isTauri() 双通道：Tauri 走 Rust，浏览器 dev 走内存 mock（开关同样可切换）。
import { invoke } from '@tauri-apps/api/core'
import type { AppDebugInfo, BuiltinTool } from '../types/builtinTools'
import { isTauri } from '../utils/isTauri'

/** 浏览器 dev 的演示目录，字段与 Rust CATALOG 保持一致。 */
const mockTools: BuiltinTool[] = [
  {
    id: 'ask',
    name: '提问与子代理委派',
    description: 'Agent 向你提问、把子任务派给子代理并查询/取消委派。',
    tools: ['ask_user_question', 'delegate_to_agent', 'get_delegation_status', 'cancel_delegation'],
    enabled: true,
    requirement: '子代理委派还需在「Agent 管理」中开启委派',
  },
  {
    id: 'browser',
    name: '浏览器操作',
    description: '在共享标签页里读取快照、截图、点击、输入与执行脚本。',
    tools: ['browser_list_tabs', 'browser_snapshot', 'browser_screenshot', 'browser_navigate'],
    enabled: true,
    requirement: '还需在「浏览器操作」中开启工具组',
  },
  {
    id: 'image',
    name: '生图',
    description: '调用已配置的生图渠道生成图片，并查询生成任务状态。',
    tools: ['image_generate', 'image_status'],
    enabled: true,
    requirement: '还需在「生图渠道」中配置至少一个渠道',
  },
  {
    id: 'knowledge',
    name: '知识库检索',
    description: '检索本地知识库 wiki：按标签筛选、全文搜索、分段读页。',
    tools: ['kb_list_available_tags', 'kb_filter_by_tags', 'kb_search', 'kb_read_page'],
    enabled: true,
    requirement: '还需在「知识库」中启用且已有 wiki 页',
  },
  {
    id: 'office',
    name: 'Office 文档操作',
    description: '读取并修改当前打开的 Word / 幻灯片 / 表格内容。',
    tools: ['office_get_document', 'office_apply_ops', 'slide_get', 'slide_apply_ops', 'slide_apply_pages', 'sheet_get_values', 'sheet_apply_cells'],
    enabled: true,
    requirement: '仅在打开了 Office 文档的窗口生效',
  },
]

let mockState = mockTools.map((tool) => ({ ...tool }))

export const builtinToolsService = {
  async list(): Promise<BuiltinTool[]> {
    if (isTauri()) return invoke<BuiltinTool[]>('builtin_tools_list')
    return mockState.map((tool) => ({ ...tool, tools: [...tool.tools] }))
  },

  async setEnabled(id: string, enabled: boolean): Promise<BuiltinTool[]> {
    if (isTauri()) return invoke<BuiltinTool[]>('builtin_tools_set_enabled', { id, enabled })
    mockState = mockState.map((tool) => (tool.id === id ? { ...tool, enabled } : tool))
    return mockState.map((tool) => ({ ...tool, tools: [...tool.tools] }))
  },

  async debugInfo(): Promise<AppDebugInfo> {
    if (isTauri()) return invoke<AppDebugInfo>('app_debug_info')
    return {
      version: '0.1.6',
      identifier: 'com.lightr.vibe',
      platform: 'browser',
      arch: 'web',
      dataDir: '(浏览器开发模式暂无本地数据目录)',
    }
  },
}
