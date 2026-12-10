// 知识库仓库：库 / 目录 / 加工状态 / 设置的唯一内存副本。
// 边界：所有变更 await knowledgeService 后更新本地状态；组件不直接 invoke。

import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type {
  KnowledgeBase,
  KnowledgeFileStatus,
  KnowledgeNode,
  KnowledgeRoundResult,
  KnowledgeSettings,
} from '../types/knowledge'
import {
  KNOWLEDGE_CHANGED_EVENT,
  KNOWLEDGE_PROCESSING_EVENT,
} from '../types/knowledge'
import { knowledgeService } from '../services/knowledgeService'
import { isTauri } from '../utils/isTauri'

const DEFAULT_SETTINGS: KnowledgeSettings = {
  enabled: false,
  pollIntervalMinutes: 5,
  processingModelKey: null,
  agentConcurrency: 3,
}

export const useKnowledgeStore = defineStore('knowledge', () => {
  const bases = ref<KnowledgeBase[]>([])
  const activeBaseId = ref<string>('default_kb')
  const relPath = ref('')
  const nodes = ref<Record<string, KnowledgeNode[]>>({})
  const statuses = ref<Record<string, KnowledgeFileStatus>>({})
  const settings = ref<KnowledgeSettings>({ ...DEFAULT_SETTINGS })
  const processing = ref(false)
  const loading = ref(false)
  const lastRound = ref<KnowledgeRoundResult | null>(null)
  const error = ref<string | null>(null)

  let listenersReady = false

  const activeBase = computed(
    () => bases.value.find((base) => base.id === activeBaseId.value) ?? null,
  )

  /** 当前目录节点（按 `kbId:relPath` 缓存）。 */
  const currentNodes = computed<KnowledgeNode[]>(
    () => nodes.value[`${activeBaseId.value}:${relPath.value}`] ?? [],
  )

  const breadcrumb = computed(() =>
    relPath.value ? relPath.value.split('/').filter(Boolean) : [],
  )

  function statusOf(node: KnowledgeNode): KnowledgeFileStatus | null {
    if (node.type !== 'file') return null
    return statuses.value[`${activeBaseId.value}/${node.id}`] ?? null
  }

  function setError(value: unknown): void {
    error.value = value instanceof Error ? value.message : String(value)
  }

  async function loadBases(): Promise<void> {
    bases.value = await knowledgeService.listBases()
    if (!bases.value.some((base) => base.id === activeBaseId.value)) {
      activeBaseId.value = bases.value[0]?.id ?? 'default_kb'
    }
  }

  async function loadDir(path = relPath.value): Promise<void> {
    const key = `${activeBaseId.value}:${path}`
    const rows = await knowledgeService.listDir(activeBaseId.value, path)
    nodes.value = { ...nodes.value, [key]: rows }
  }

  async function refreshStatuses(): Promise<void> {
    statuses.value = await knowledgeService.fileStatuses()
  }

  async function init(): Promise<void> {
    if (loading.value) return
    loading.value = true
    try {
      await Promise.all([loadBases(), loadDir(''), refreshStatuses()])
      settings.value = await knowledgeService.getSettings()
      processing.value = await knowledgeService.processingStatus()
      setupListeners()
    } catch (e) {
      setError(e)
    } finally {
      loading.value = false
    }
  }

  async function selectBase(id: string): Promise<void> {
    activeBaseId.value = id
    relPath.value = ''
    await loadDir('').catch(setError)
  }

  async function enterDir(path: string): Promise<void> {
    relPath.value = path
    await loadDir(path).catch(setError)
  }

  async function goTo(index: number): Promise<void> {
    // index = -1 表示根目录
    const parts = breadcrumb.value.slice(0, index + 1)
    await enterDir(parts.join('/'))
  }

  async function refresh(): Promise<void> {
    try {
      await Promise.all([loadDir(), refreshStatuses()])
    } catch (e) {
      setError(e)
    }
  }

  async function addFiles(
    paths: string[],
    moveFiles: boolean,
    kbId: string = activeBaseId.value,
  ): Promise<void> {
    try {
      await knowledgeService.addFiles(kbId, paths, moveFiles)
      if (kbId !== activeBaseId.value) {
        activeBaseId.value = kbId
        relPath.value = ''
      }
      await refresh()
    } catch (e) {
      setError(e)
      throw e
    }
  }

  async function removeEntry(path: string): Promise<void> {
    try {
      await knowledgeService.deleteEntry(activeBaseId.value, path)
      await refresh()
    } catch (e) {
      setError(e)
      throw e
    }
  }

  async function renameEntry(path: string, newName: string): Promise<void> {
    try {
      await knowledgeService.renameEntry(activeBaseId.value, path, newName)
      await refresh()
    } catch (e) {
      setError(e)
      throw e
    }
  }

  async function createBase(name: string): Promise<void> {
    await knowledgeService.createBase(name)
    await loadBases()
  }

  async function renameBase(oldName: string, newName: string): Promise<void> {
    await knowledgeService.renameBase(oldName, newName)
    await loadBases()
  }

  async function deleteBase(name: string): Promise<void> {
    await knowledgeService.deleteBase(name)
    if (activeBaseId.value === name) activeBaseId.value = 'default_kb'
    relPath.value = ''
    await loadBases()
    await refresh()
  }

  async function scanNow(): Promise<KnowledgeRoundResult> {
    processing.value = true
    try {
      const result = await knowledgeService.scanNow()
      lastRound.value = result
      await refresh()
      return result
    } finally {
      processing.value = false
    }
  }

  async function retryFailed(): Promise<KnowledgeRoundResult> {
    processing.value = true
    try {
      const result = await knowledgeService.retryFailed()
      lastRound.value = result
      await refresh()
      return result
    } finally {
      processing.value = false
    }
  }

  /** 删除旧 wiki 页并在后台重新解析某个原始文件。 */
  async function reprocessSource(path: string): Promise<void> {
    await knowledgeService.reprocessSource(activeBaseId.value, path)
    await refresh()
  }

  async function saveSettings(next: KnowledgeSettings): Promise<void> {
    settings.value = await knowledgeService.setSettings(next)
  }

  async function clearWiki(): Promise<void> {
    await knowledgeService.clearWiki()
    await refresh()
  }

  async function deleteWiki(paths: string[]): Promise<void> {
    await knowledgeService.deleteWiki(activeBaseId.value, paths)
    await refresh()
  }

  async function readWikiPage(path: string): Promise<string | null> {
    const page = await knowledgeService.readWikiPage(activeBaseId.value, path)
    return page?.content ?? null
  }

  function setupListeners(): void {
    if (listenersReady || !isTauri()) return
    listenersReady = true
    void import('@tauri-apps/api/event').then(({ listen }) => {
      void listen(KNOWLEDGE_CHANGED_EVENT, () => {
        void refresh()
        void loadBases()
      })
      void listen<boolean>(KNOWLEDGE_PROCESSING_EVENT, (event) => {
        processing.value = Boolean(event.payload)
      })
    })
  }

  return {
    bases,
    activeBaseId,
    activeBase,
    relPath,
    breadcrumb,
    nodes,
    currentNodes,
    statuses,
    settings,
    processing,
    loading,
    lastRound,
    error,
    init,
    refresh,
    loadBases,
    loadDir,
    refreshStatuses,
    selectBase,
    enterDir,
    goTo,
    addFiles,
    removeEntry,
    renameEntry,
    createBase,
    renameBase,
    deleteBase,
    scanNow,
    retryFailed,
    reprocessSource,
    saveSettings,
    clearWiki,
    deleteWiki,
    readWikiPage,
    statusOf,
  }
})
