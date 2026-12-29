import { invoke } from '@tauri-apps/api/core'
import { emit, listen } from '@tauri-apps/api/event'
import { getAllWindows } from '@tauri-apps/api/window'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { restartVotes, type Vote } from '../utils/restartVotes'
import { isTauri } from '../utils/isTauri'
import { createId } from '../utils/id'

export interface UpdateStatus {
  phase: 'idle' | 'checking' | 'latest' | 'available' | 'downloading' | 'ready' | 'installing' | 'error'
  downloaded: number
  total?: number
  manual: boolean
  version?: string
  notes?: string
  error?: string
}

export type UpdateAction = 'status' | 'check' | 'download' | 'install' | 'defer'

export function updateRequest(action: UpdateAction): Promise<UpdateStatus> {
  if (!isTauri()) return Promise.reject(new Error('请在桌面应用中检查更新'))
  return invoke<UpdateStatus>(`update_${action}`)
}

export function onUpdateStatus(receive: (status: UpdateStatus) => void) {
  return getCurrentWebviewWindow().listen<UpdateStatus>('update-status', ({ payload }) => receive(payload))
}

// 编辑器尚未加载、窗口无响应或存在未保存内容时，一律中止重启。
export async function listenForRestart(label: string, canRestart: () => boolean) {
  let lock: string | undefined
  let timeout: number | undefined
  function unlock() {
    clearTimeout(timeout)
    if (lock) document.body.inert = false
    lock = undefined
  }
  const release = await listen<string>('update-unlock', ({ payload }) => {
    if (lock === payload) unlock()
  })
  try {
    const stop = await listen<string>('update-preflight', ({ payload: id }) => {
      const safe = !lock && canRestart()
      if (safe) {
        lock = id
        document.body.inert = true
        timeout = window.setTimeout(unlock, 15000)
      }
      void emit<Vote>('update-vote', { id, label, safe })
    })
    return () => { stop(); release(); unlock() }
  } catch (error) {
    release()
    throw error
  }
}

export function installAfterPreflight() {
  return afterWindowChecks(() => updateRequest('install'))
}

export async function afterWindowChecks<T>(proceed: () => Promise<T>): Promise<T> {
  const id = createId('update')
  const labels = new Set((await getAllWindows()).map(win => win.label))
  if (!labels.size) throw new Error('无法确认窗口状态，请稍后重试')
  const votes = restartVotes(id, labels)
  const stop = await listen<Vote>('update-vote', ({ payload }) => votes.receive(payload))
  const timer = window.setTimeout(votes.cancel, 4000)
  try {
    await emit('update-preflight', id)
    if (!await votes.ready || (await getAllWindows()).some(win => !labels.has(win.label))) {
      throw new Error('请先保存各窗口的修改，等待文档任务完成或关闭无响应窗口，再重试。')
    }
    return await proceed()
  } finally {
    clearTimeout(timer)
    stop()
    await emit('update-unlock', id)
  }
}
