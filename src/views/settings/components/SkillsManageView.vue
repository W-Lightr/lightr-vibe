<script setup lang="ts">
// Skills 管理分区：页头（计数 / 搜索 / 新建 / 导入 / 全部同步）+ 三列卡片网格。
// 数据来自 skills store；分配、同步、删除均经 store → service，组件不直接 invoke。
import { computed, onMounted, reactive, ref } from 'vue'
import { useDialog, useMessage } from 'naive-ui'
import { FolderInput, Plus, RefreshCw, Search } from 'lucide-vue-next'
import type { EngineWire } from '../../../types/engine'
import type { SkillLink, SkillView } from '../../../types/skills'
import { skillErrorMessage } from '../../../types/skills'
import { useSkillsStore } from '../../../stores/skills'
import { isTauri } from '../../../utils/isTauri'
import SkillCard from './SkillCard.vue'
import SkillEditDialog from './SkillEditDialog.vue'
import SkillImportDialog from './SkillImportDialog.vue'

const store = useSkillsStore()
const message = useMessage()
const dialog = useDialog()

const search = ref('')
const editOpen = ref(false)
const editing = ref<SkillView | null>(null)
const importOpen = ref(false)
const busyIds = reactive(new Set<string>())

const browserMode = computed(() => !isTauri())

const filtered = computed<SkillView[]>(() => {
  const keyword = search.value.trim().toLowerCase()
  if (!keyword) return store.skills
  return store.skills.filter(
    (skill) =>
      skill.name.toLowerCase().includes(keyword) ||
      skill.description.toLowerCase().includes(keyword) ||
      skill.dir.toLowerCase().includes(keyword),
  )
})

function errorText(err: unknown): string {
  return skillErrorMessage(err)
}

function openCreate() {
  editing.value = null
  editOpen.value = true
}

function openEdit(skill: SkillView) {
  editing.value = skill
  editOpen.value = true
}

function onSaved(skill: SkillView) {
  message.success(editing.value ? `已保存「${skill.name}」` : `已创建「${skill.name}」`)
}

function onImported(skill: SkillView) {
  message.success(`已导入「${skill.name}」`)
}

function confirmDelete(skill: SkillView) {
  dialog.warning({
    title: '删除技能',
    content: `确定删除「${skill.name}」吗？将同时移除所有已分配的 Agent 目录链接，并删除技能源目录，此操作不可撤销。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await store.remove(skill.id)
        message.success(`已删除「${skill.name}」`)
      } catch (err) {
        message.error(errorText(err))
      }
    },
  })
}

async function onAssign(skill: SkillView, agents: EngineWire[]) {
  busyIds.add(skill.id)
  try {
    const links = await store.assign(skill.id, agents)
    const conflicts = links.filter((link) => link.state === 'conflict' || link.state === 'error').length
    if (conflicts > 0) {
      message.warning(`分配已更新，但有 ${conflicts} 处链接冲突，请在卡片上查看`)
    } else {
      message.success(`已更新「${skill.name}」的分配（新建或重连会话后生效）`)
    }
  } catch (err) {
    message.error(errorText(err))
  } finally {
    busyIds.delete(skill.id)
  }
}

/** 汇总链接操作结果：仅列出非零项，全部为零时提示已是最新 */
function syncSummary(results: SkillLink[]): string {
  const created = results.filter((item) => item.state === 'created').length
  const removed = results.filter((item) => item.state === 'removed').length
  const conflicts = results.filter((item) => item.state === 'conflict').length
  const missing = results.filter((item) => item.state === 'missing').length
  const errors = results.filter((item) => item.state === 'error').length
  const parts: string[] = []
  if (created) parts.push(`新建 ${created}`)
  if (removed) parts.push(`移除 ${removed}`)
  if (conflicts) parts.push(`冲突 ${conflicts}`)
  if (missing) parts.push(`失效 ${missing}`)
  if (errors) parts.push(`失败 ${errors}`)
  return parts.length > 0 ? `同步完成：${parts.join('，')}` : '所有链接已是最新'
}

async function onSyncOne(skill: SkillView) {
  busyIds.add(skill.id)
  try {
    message.success(syncSummary(await store.syncOne(skill.id)))
  } catch (err) {
    message.error(errorText(err))
  } finally {
    busyIds.delete(skill.id)
  }
}

async function onSyncAll() {
  try {
    const results = await store.syncAll()
    const failed = results.filter((item) => item.state === 'conflict' || item.state === 'error').length
    if (failed > 0) message.warning(syncSummary(results))
    else message.success(syncSummary(results))
  } catch (err) {
    message.error(errorText(err))
  }
}

async function openDir(skill: SkillView) {
  try {
    await store.openDir(skill.id)
    if (!browserMode.value) message.success('已打开技能目录')
  } catch (err) {
    message.error(errorText(err))
  }
}

onMounted(async () => {
  try {
    await store.load()
  } catch (err) {
    message.error(errorText(err))
  }
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <!-- 页头：标题 / 计数 / 搜索 / 操作 -->
    <header class="shrink-0 border-b border-neutral-200 bg-white px-5 py-4">
      <div class="flex flex-wrap items-center gap-2">
        <h2 class="text-[15px] font-semibold text-neutral-900">Skills</h2>
        <span class="rounded-full bg-neutral-100 px-1.5 py-0.5 text-[11px] text-neutral-500">
          {{ store.count }}
        </span>
        <span class="flex-1" />

        <label
          class="flex h-8 items-center gap-1.5 rounded-md border border-neutral-200 px-2 focus-within:border-neutral-900"
        >
          <Search class="h-3.5 w-3.5 shrink-0 text-neutral-400" />
          <input
            v-model="search"
            class="w-36 border-0 bg-transparent text-[12px] text-neutral-700 outline-none placeholder:text-neutral-400"
            placeholder="搜索技能"
          />
        </label>

        <button
          type="button"
          class="flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-neutral-200 px-2.5 text-[12px] text-neutral-600 transition-colors hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="store.loading"
          @click="importOpen = true"
        >
          <FolderInput class="h-3.5 w-3.5" />
          导入目录
        </button>

        <button
          type="button"
          class="flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-neutral-200 px-2.5 text-[12px] text-neutral-600 transition-colors hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="store.syncing || store.loading || store.count === 0"
          title="按当前分配重建 / 清理所有引擎链接"
          @click="onSyncAll"
        >
          <RefreshCw class="h-3.5 w-3.5" :class="store.syncing && 'animate-spin'" />
          全部同步
        </button>

        <button
          type="button"
          class="flex h-8 cursor-pointer items-center gap-1.5 rounded-md bg-neutral-900 px-2.5 text-[12px] text-white transition-colors hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="store.loading"
          @click="openCreate"
        >
          <Plus class="h-3.5 w-3.5" />
          新建技能
        </button>
      </div>

      <p class="mt-1.5 text-[11px] text-neutral-400">
        技能通过目录链接分发到各 Agent；分配变更在新建或重连会话后生效。
      </p>
    </header>

    <!-- 内容区：独立滚动 -->
    <div class="min-h-0 flex-1 overflow-y-auto bg-neutral-50 p-5">
      <!-- 浏览器模式提示条 -->
      <div
        v-if="browserMode"
        class="mb-3 rounded-md border border-neutral-300 bg-neutral-100 px-3 py-1.5 text-[11px] text-neutral-600"
      >
        浏览器模式：数据为内存 mock，不会读写真实技能目录与 Agent 链接。
      </div>

      <!-- 加载骨架 -->
      <div
        v-if="store.loading && store.skills.length === 0"
        class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
      >
        <div
          v-for="n in 4"
          :key="n"
          class="h-[132px] animate-pulse rounded-md border border-neutral-200 bg-white"
        />
      </div>

      <!-- 卡片网格 -->
      <div
        v-else-if="filtered.length > 0"
        class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
      >
        <SkillCard
          v-for="skill in filtered"
          :key="skill.id"
          :skill="skill"
          :engines="store.engines"
          :busy="busyIds.has(skill.id) || store.syncing"
          @edit="openEdit(skill)"
          @remove="confirmDelete(skill)"
          @open-dir="openDir(skill)"
          @sync="onSyncOne(skill)"
          @assign="onAssign(skill, $event)"
        />
      </div>

      <!-- 空状态 -->
      <div v-else class="flex h-full min-h-[240px] flex-col items-center justify-center gap-2">
        <p class="text-[13px] text-neutral-500">
          {{ search.trim() ? '没有匹配的技能' : '还没有技能' }}
        </p>
        <p v-if="!search.trim()" class="text-[11px] text-neutral-400">
          新建一个空技能，或从本地目录导入。
        </p>
        <button
          v-if="!search.trim()"
          type="button"
          class="mt-1 flex cursor-pointer items-center gap-1.5 rounded-md bg-neutral-900 px-2.5 py-1.5 text-[12px] text-white transition-colors hover:bg-neutral-800"
          @click="openCreate"
        >
          <Plus class="h-3.5 w-3.5" />
          新建技能
        </button>
      </div>
    </div>

    <!-- 对话框 -->
    <SkillEditDialog
      :open="editOpen"
      :skill="editing"
      @close="editOpen = false"
      @saved="onSaved"
    />
    <SkillImportDialog
      :open="importOpen"
      @close="importOpen = false"
      @imported="onImported"
    />
  </div>
</template>
