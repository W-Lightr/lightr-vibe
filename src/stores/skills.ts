// 技能管理 store：列表 / 引擎目标表 / 增删改与分配同步（design §7.3）。
// 约定：不做乐观更新，一律等 service 成功后替换本地数据；失败抛中文 Error。
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { EngineWire } from '../types/engine'
import type {
  SkillEngineView,
  SkillLink,
  SkillPatch,
  SkillView,
  SkillsSnapshot,
} from '../types/skills'
import { skillErrorMessage } from '../types/skills'
import { skillsService } from '../services/skillsService'

export const useSkillsStore = defineStore('skills', () => {
  // state
  const skills = ref<SkillView[]>([])
  const engines = ref<SkillEngineView[]>([])
  const loading = ref(false)
  const syncing = ref(false)
  const error = ref<string | null>(null)
  /** 已成功拉取过一次（避免重复进入页面时反复读盘） */
  const loaded = ref(false)

  // getters
  const count = computed(() => skills.value.length)

  /** 单个技能（供对话框等按 id 取最新副本） */
  function get(id: string | null | undefined): SkillView | null {
    return id ? (skills.value.find((skill) => skill.id === id) ?? null) : null
  }

  function applySnapshot(snapshot: SkillsSnapshot) {
    skills.value = snapshot.skills
    engines.value = snapshot.engines
    loaded.value = true
  }

  function upsert(next: SkillView) {
    const index = skills.value.findIndex((skill) => skill.id === next.id)
    if (index >= 0) skills.value.splice(index, 1, next)
    else skills.value.push(next)
  }

  /** 统一错误出口：写入 error 并抛出中文 Error */
  function fail(err: unknown): Error {
    const text = skillErrorMessage(err)
    error.value = text
    return new Error(text)
  }

  /** 加载技能与引擎目标表；loaded 后默认跳过，force 强制刷新 */
  async function load(force = false): Promise<void> {
    if (loading.value) return
    if (loaded.value && !force) return
    loading.value = true
    error.value = null
    try {
      applySnapshot(await skillsService.list())
    } catch (err) {
      throw fail(err)
    } finally {
      loading.value = false
    }
  }

  /** 新建技能（成功后插入卡片） */
  async function create(
    name: string,
    description?: string,
    content?: string,
  ): Promise<SkillView> {
    error.value = null
    try {
      const next = await skillsService.create(name, description, content)
      upsert(next)
      return next
    } catch (err) {
      throw fail(err)
    }
  }

  /** 从本地目录导入技能 */
  async function importDir(sourceDir: string): Promise<SkillView> {
    error.value = null
    try {
      const next = await skillsService.importDir(sourceDir)
      upsert(next)
      return next
    } catch (err) {
      throw fail(err)
    }
  }

  /** 编辑技能元信息（仅 service 成功后替换） */
  async function update(id: string, patch: SkillPatch): Promise<SkillView> {
    error.value = null
    try {
      const next = await skillsService.update(id, patch)
      upsert(next)
      return next
    } catch (err) {
      throw fail(err)
    }
  }

  /** 删除技能（链接与源目录由 Rust 清理） */
  async function remove(id: string): Promise<void> {
    error.value = null
    try {
      await skillsService.remove(id)
      skills.value = skills.value.filter((skill) => skill.id !== id)
    } catch (err) {
      throw fail(err)
    }
  }

  /**
   * 更新分配并同步链接。
   * 返回本次链接操作结果，供页面提示「新建/移除/冲突」数量。
   */
  async function assign(id: string, agents: EngineWire[]): Promise<SkillLink[]> {
    error.value = null
    try {
      const result = await skillsService.assign(id, agents)
      upsert(result.skill)
      return result.links
    } catch (err) {
      throw fail(err)
    }
  }

  /** 同步后重新拉取快照（SyncResult 只带链接结果，卡片状态可能已变化） */
  async function refreshAfterSync(): Promise<void> {
    try {
      applySnapshot(await skillsService.list())
    } catch {
      // 同步已成功；刷新失败不覆盖本次结果，保留旧卡片即可。
    }
  }

  /** 单个技能同步 */
  async function syncOne(id: string): Promise<SkillLink[]> {
    syncing.value = true
    error.value = null
    try {
      const result = await skillsService.sync(id)
      await refreshAfterSync()
      return result.results
    } catch (err) {
      throw fail(err)
    } finally {
      syncing.value = false
    }
  }

  /** 全部技能同步（逐项 reconcile，单项失败不影响其他项） */
  async function syncAll(): Promise<SkillLink[]> {
    syncing.value = true
    error.value = null
    try {
      const result = await skillsService.sync()
      await refreshAfterSync()
      return result.results
    } catch (err) {
      throw fail(err)
    } finally {
      syncing.value = false
    }
  }

  /** 打开技能源目录（id 省略 = 技能根目录） */
  async function openDir(id?: string): Promise<void> {
    error.value = null
    try {
      await skillsService.openDir(id)
    } catch (err) {
      throw fail(err)
    }
  }

  return {
    skills,
    engines,
    loading,
    syncing,
    error,
    loaded,
    count,
    get,
    load,
    create,
    importDir,
    update,
    remove,
    assign,
    syncOne,
    syncAll,
    openDir,
  }
})
