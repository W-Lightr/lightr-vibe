<script setup lang="ts">
// 内置技能列表（调试分区内复用）：随应用发布的内置 MCP 工具组开关。
// 开关立即写盘；关闭后新会话不再注入该工具组（已连接的会话需重连/新建）。
import { computed, onMounted, ref } from 'vue'
import { NSwitch, useMessage } from 'naive-ui'
import { AlertTriangle, Wrench } from 'lucide-vue-next'
import type { BuiltinTool } from '../../../types/builtinTools'
import { builtinToolsService } from '../../../services/builtinToolsService'

const message = useMessage()
const tools = ref<BuiltinTool[]>([])
const loading = ref(true)
const savingId = ref<string | null>(null)
const loadError = ref('')

const enabledCount = computed(() => tools.value.filter((tool) => tool.enabled).length)

async function load(): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    tools.value = await builtinToolsService.list()
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : '读取内置技能失败'
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void load()
})

async function toggle(tool: BuiltinTool, enabled: boolean): Promise<void> {
  savingId.value = tool.id
  try {
    tools.value = await builtinToolsService.setEnabled(tool.id, enabled)
    message.success(enabled ? `已启用「${tool.name}」` : `已关闭「${tool.name}」`)
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存失败')
  } finally {
    savingId.value = null
  }
}
</script>

<template>
  <div>
    <p v-if="loading" class="text-caption text-neutral-500">正在读取内置技能…</p>
    <p v-else-if="loadError" class="text-caption text-red-600">{{ loadError }}</p>

    <template v-else>
      <p class="mb-2 text-caption text-neutral-500">
        {{ enabledCount }} / {{ tools.length }} 已启用，关闭后新建会话不再注入对应工具。
      </p>

      <section
        v-for="tool in tools"
        :key="tool.id"
        class="mb-3 rounded-lg border border-line bg-white"
      >
        <div class="flex items-start gap-3 px-4 py-3.5">
          <Wrench class="mt-0.5 h-4 w-4 shrink-0 text-neutral-500" />
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
              <p class="text-body font-medium text-neutral-800">{{ tool.name }}</p>
              <span
                class="rounded-full px-1.5 py-0.5 text-caption"
                :class="
                  tool.enabled ? 'bg-blue-50 text-blue-600' : 'bg-neutral-100 text-neutral-500'
                "
              >
                {{ tool.enabled ? '已启用' : '已关闭' }}
              </span>
            </div>
            <p class="mt-0.5 text-caption text-neutral-500">{{ tool.description }}</p>
            <div class="mt-2 flex flex-wrap gap-1.5">
              <code
                v-for="name in tool.tools"
                :key="name"
                class="rounded bg-neutral-50 px-1.5 py-0.5 font-mono text-[11px] text-neutral-600"
              >
                {{ name }}
              </code>
            </div>
            <p v-if="tool.requirement" class="mt-2 flex items-center gap-1 text-caption text-amber-700">
              <AlertTriangle class="h-3.5 w-3.5 shrink-0" />
              {{ tool.requirement }}
            </p>
          </div>
          <NSwitch
            :value="tool.enabled"
            :loading="savingId === tool.id"
            :disabled="savingId !== null"
            @update:value="(value: boolean) => toggle(tool, value)"
          />
        </div>
      </section>

      <p class="text-caption leading-relaxed text-neutral-500">
        工具组在会话建立时注入，改动后新建会话生效；已打开的会话需要重连。你自己安装的 Skills 与 MCP
        分别在「Skills」「MCP」分区管理。
      </p>
    </template>
  </div>
</template>
