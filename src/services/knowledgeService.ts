// 知识库服务层：kb_* 命令的唯一入口（tauri-bridge spec §2 边界）。
// isTauri() 双通道：Tauri 走 Rust invoke；浏览器 dev 走 knowledgeMock。
// 组件 / store 永远不直接 invoke；参数 camelCase 与 Rust serde 对齐。

import { invoke } from '@tauri-apps/api/core'
import type {
  KnowledgeBase,
  KnowledgeFileStatus,
  KnowledgeNode,
  KnowledgeRoundResult,
  KnowledgeSettings,
  WikiPageContent,
} from '../types/knowledge'
import { isTauri } from '../utils/isTauri'
import {
  mockAddFiles,
  mockCreateBase,
  mockDeleteBase,
  mockDeleteEntry,
  mockFileStatuses,
  mockGetSettings,
  mockListBases,
  mockListDir,
  mockReadWikiPage,
  mockRenameBase,
  mockRenameEntry,
  mockRound,
  mockSetSettings,
} from './knowledgeMock'

export const knowledgeService = {
  async listBases(): Promise<KnowledgeBase[]> {
    if (!isTauri()) return mockListBases()
    return invoke<KnowledgeBase[]>('kb_list_bases')
  },

  async listDir(kbId: string, relPath: string): Promise<KnowledgeNode[]> {
    if (!isTauri()) return mockListDir()
    return invoke<KnowledgeNode[]>('kb_list_dir', { kbId, relPath })
  },

  async createBase(name: string): Promise<void> {
    if (!isTauri()) {
      mockCreateBase(name)
      return
    }
    await invoke('kb_create_base', { name })
  },

  async renameBase(oldName: string, newName: string): Promise<void> {
    if (!isTauri()) {
      mockRenameBase(oldName, newName)
      return
    }
    await invoke('kb_rename_base', { oldName, newName })
  },

  async deleteBase(name: string): Promise<void> {
    if (!isTauri()) {
      mockDeleteBase(name)
      return
    }
    await invoke('kb_delete_base', { name })
  },

  async addFiles(kbId: string, paths: string[], moveFiles: boolean): Promise<void> {
    if (!isTauri()) {
      mockAddFiles()
      return
    }
    await invoke('kb_add_files', { kbId, paths, moveFiles })
  },

  async deleteEntry(kbId: string, relPath: string): Promise<void> {
    if (!isTauri()) {
      mockDeleteEntry()
      return
    }
    await invoke('kb_delete_entry', { kbId, relPath })
  },

  async renameEntry(kbId: string, relPath: string, newName: string): Promise<void> {
    if (!isTauri()) {
      mockRenameEntry()
      return
    }
    await invoke('kb_rename_entry', { kbId, relPath, newName })
  },

  async fileStatuses(): Promise<Record<string, KnowledgeFileStatus>> {
    if (!isTauri()) return mockFileStatuses()
    return invoke<Record<string, KnowledgeFileStatus>>('kb_file_statuses')
  },

  async getSettings(): Promise<KnowledgeSettings> {
    if (!isTauri()) return mockGetSettings()
    return invoke<KnowledgeSettings>('kb_settings_get')
  },

  async setSettings(settings: KnowledgeSettings): Promise<KnowledgeSettings> {
    if (!isTauri()) return mockSetSettings(settings)
    return invoke<KnowledgeSettings>('kb_settings_set', { settings })
  },

  async scanNow(): Promise<KnowledgeRoundResult> {
    if (!isTauri()) return mockRound()
    return invoke<KnowledgeRoundResult>('kb_scan_now')
  },

  async retryFailed(): Promise<KnowledgeRoundResult> {
    if (!isTauri()) return mockRound()
    return invoke<KnowledgeRoundResult>('kb_retry_failed')
  },

  /** 删除某文件的旧 wiki 页并在后台重新解析（用于占位页/失败页）。 */
  async reprocessSource(kbId: string, relPath: string): Promise<void> {
    if (!isTauri()) return
    await invoke('kb_reprocess_source', { kbId, relPath })
  },

  async processingStatus(): Promise<boolean> {
    if (!isTauri()) return false
    return invoke<boolean>('kb_processing_status')
  },

  async clearWiki(): Promise<void> {
    if (!isTauri()) return
    await invoke('kb_clear_wiki')
  },

  async deleteWiki(kbId: string, relPaths: string[]): Promise<void> {
    if (!isTauri()) return
    await invoke('kb_delete_wiki', { kbId, relPaths })
  },

  async readWikiPage(kbId: string, relPath: string): Promise<WikiPageContent | null> {
    if (!isTauri()) return mockReadWikiPage()
    return invoke<WikiPageContent | null>('kb_read_wiki_page', { kbId, relPath })
  },
}
