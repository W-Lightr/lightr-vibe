<script setup lang="ts">
// 浏览器操作分区：总开关 + 能力边界说明。
// 开关与右栏「浏览器」页签共用 browser store（同一状态源）；关闭时隐藏全部
// 标签但保留标签数组，再次开启原页面仍在。
import { computed, onMounted, ref } from 'vue'
import { NSwitch, useMessage } from 'naive-ui'
import { Globe, ShieldAlert } from 'lucide-vue-next'
import { useBrowserStore } from '../../../stores/browser'
import { isTauri } from '../../../utils/isTauri'

const store = useBrowserStore()
const message = useMessage()
const saving = ref(false)
/** 浏览器 dev 没有原生表面，开关只影响 mock 标签。 */
const browserMode = computed(() => !isTauri())

onMounted(() => {
  void store.initialize()
})

async function onToggle(value: boolean): Promise<void> {
  saving.value = true
  try {
    await store.setEnabled(value)
    message.success(value ? '已开启内置浏览器' : '已关闭内置浏览器')
  } catch (err) {
    message.error(err instanceof Error ? err.message : '切换开关失败')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <header class="shrink-0 border-b border-neutral-200 bg-white px-5 py-4">
      <div class="flex items-center gap-2">
        <h2 class="text-[15px] font-semibold text-neutral-900">浏览器操作</h2>
        <span
          class="rounded-full px-1.5 py-0.5 text-[11px]"
          :class="store.enabled ? 'bg-blue-50 text-blue-600' : 'bg-neutral-100 text-neutral-500'"
        >
          {{ store.enabled ? '已开启' : '已关闭' }}
        </span>
      </div>
      <p class="mt-1 text-[12px] text-neutral-500">
        在工作区右栏内嵌浏览器，用于查看文档、预览本地页面。
      </p>
    </header>

    <div class="min-h-0 flex-1 overflow-y-auto px-5 py-4">
      <section class="rounded-lg border border-neutral-200 bg-white">
        <div class="flex items-center gap-3 px-4 py-3.5">
          <Globe class="h-4 w-4 shrink-0 text-neutral-500" />
          <div class="min-w-0 flex-1">
            <p class="text-[13px] font-medium text-neutral-800">启用内置浏览器</p>
            <p class="mt-0.5 text-[11px] text-neutral-500">
              开启后右栏出现「浏览器」页签；关闭时隐藏页签与全部页面，已打开的标签会保留。
            </p>
          </div>
          <NSwitch
            :value="store.enabled"
            :loading="saving"
            :disabled="!store.initialized"
            @update:value="onToggle"
          />
        </div>
      </section>

      <section class="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
        <div class="flex items-start gap-2.5">
          <ShieldAlert class="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <div class="min-w-0 text-[11px] leading-relaxed text-amber-800">
            <p class="font-medium">Agent 访问页面需要单独授权</p>
            <p class="mt-1">
              本版本只提供浏览表面：页面运行在独立进程与隔离世界中，Agent
              无法读取页面内容，也无法点击或输入。后续版本提供读取与操作能力时，需要按站点逐个授权。
            </p>
          </div>
        </div>
      </section>

      <p v-if="browserMode" class="mt-3 text-[11px] text-neutral-400">
        当前是浏览器开发模式：没有原生页面，开关只控制演示用的模拟标签。
      </p>
    </div>
  </div>
</template>
