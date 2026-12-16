import { isTauri } from '../utils/isTauri'

export interface Change {
  status: string
  path: string
  previous: string | null
}

export async function listChanges(root: string) {
  if (!isTauri()) throw new Error('请在桌面端查看 Git 变更')
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<Change[]>('git_changes', { root })
}

export async function comparison(root: string, path: string) {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<[string, string]>('git_comparison', { root, path })
}

export async function saveComparison(root: string, path: string, expected: string, text: string) {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<void>('git_save_comparison', { root, path, expected, text })
}

export async function openComparison(root: string, path: string) {
  const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow')
  const win = new WebviewWindow(`git-diff-${crypto.randomUUID()}`, {
    url: `git-diff?${new URLSearchParams({ root, path })}`,
    title: 'Git 变更 · HEAD 与当前版本',
    width: 1160, height: 760, minWidth: 680, minHeight: 380, center: true,
    decorations: false,
    shadow: false,
  })
  await new Promise<void>((resolve, reject) => {
    void win.once('tauri://created', () => resolve())
    void win.once('tauri://error', e => reject(new Error(String(e.payload))))
  })
}
