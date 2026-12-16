// 侧栏终端服务：PTY 会话的打开/写入/调尺寸/关闭，以及输出事件名常量。
// 边界：组件不直接 invoke；输出经全局 Tauri 事件流式推送。

import { invoke } from '@tauri-apps/api/core'
import { isTauri } from '../utils/isTauri'

/** 输出事件：`{ id, data }`，data 含 ANSI 转义序列。 */
export const TERMINAL_OUTPUT_EVENT = 'terminal-output'
/** 退出事件：`{ id, code }`；code 为 null 表示拿不到退出码。 */
export const TERMINAL_EXIT_EVENT = 'terminal-exit'

export interface TerminalOpenResult {
  id: string
  shell: string
  cwd: string
}

export interface TerminalOutputPayload {
  id: string
  data: string
}

export interface TerminalExitPayload {
  id: string
  code: number | null
}

export const terminalService = {
  /** 会话 id 由前端生成：启动期输出（CSI 6n 光标查询）要在 invoke 返回前就能接收。 */
  async open(options: { id: string; cwd?: string; cols: number; rows: number }): Promise<TerminalOpenResult> {
    if (!isTauri()) throw new Error('终端需要在桌面端使用')
    return invoke<TerminalOpenResult>('terminal_open', {
      id: options.id,
      cwd: options.cwd ?? null,
      cols: options.cols,
      rows: options.rows,
    })
  },

  /** 写入按键/粘贴内容；会话已退出时静默忽略。 */
  async write(id: string, data: string): Promise<void> {
    if (!isTauri()) return
    await invoke('terminal_write', { id, data })
  },

  /** 同步 PTY 尺寸（vim 等全屏程序依赖它）。 */
  async resize(id: string, cols: number, rows: number): Promise<void> {
    if (!isTauri()) return
    await invoke('terminal_resize', { id, cols, rows })
  },

  /** 结束会话（标签卸载 / 重启终端）。 */
  async close(id: string): Promise<void> {
    if (!isTauri()) return
    await invoke('terminal_close', { id })
  },
}
