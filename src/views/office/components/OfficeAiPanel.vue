<script setup lang="ts">
// Lightr Agent 面板骨架：本阶段只展示入口与能力预告，不伪造 AI 回复。
// 下一阶段接入 lightr-office MCP 后，这里改为真实对话与工具状态流。
import { ref } from 'vue'
import { useMessage } from 'naive-ui'
import { Bot, Send, Sparkles } from 'lucide-vue-next'

const message = useMessage()
const prompt = ref('')

const quickActions = ['生成大纲', '润色全文', '扩写选中内容', '检查错别字']

function useQuickAction(text: string): void {
  prompt.value = text
}

function send(): void {
  const text = prompt.value.trim()
  if (!text) return
  message.info('Office 工具尚未接入，下一阶段将连接 Lightr Agent。')
  prompt.value = ''
}
</script>

<template>
  <aside class="flex w-80 shrink-0 flex-col border-l border-line-subtle bg-surface-panel">
    <div class="flex h-12 shrink-0 items-center gap-2 border-b border-line-subtle px-4">
      <Bot class="h-4 w-4 text-neutral-500" />
      <span class="text-title-sm font-semibold text-neutral-900">Lightr Agent</span>
      <span class="ml-auto rounded-md bg-surface-raised px-1.5 py-0.5 text-micro text-neutral-500">
        接入中
      </span>
    </div>

    <div class="min-h-0 flex-1 overflow-auto px-4 py-4">
      <div class="rounded-card border border-line-subtle bg-surface-raised p-3 shadow-elev-1">
        <div class="flex items-center gap-2">
          <Sparkles class="h-4 w-4 text-neutral-500" />
          <span class="text-body-sm font-medium text-neutral-800">Office 创作助手</span>
        </div>
        <p class="mt-2 text-caption leading-5 text-neutral-500">
          接入后可以直接对话生成文档、表格和演示稿，并按你的要求调整内容与格式。
        </p>
      </div>

      <div class="mt-4">
        <p class="text-caption font-medium text-neutral-500">快捷指令</p>
        <div class="mt-2 flex flex-wrap gap-1.5">
          <button
            v-for="action in quickActions"
            :key="action"
            class="cursor-pointer rounded-md border border-line-subtle bg-surface-raised px-2 py-1 text-caption text-neutral-600 transition-colors hover:bg-surface-hover hover:text-neutral-900"
            @click="useQuickAction(action)"
          >
            {{ action }}
          </button>
        </div>
      </div>

      <div class="mt-4 rounded-card border border-dashed border-line bg-surface-raised p-3">
        <p class="text-caption text-neutral-500">
          当前为工作区骨架。发送消息会提示接入状态，不会生成虚假内容。
        </p>
      </div>
    </div>

    <div class="shrink-0 border-t border-line-subtle p-3">
      <div class="rounded-lg border border-line bg-surface-raised p-2 shadow-elev-1">
        <textarea
          v-model="prompt"
          class="field-focus min-h-[72px] w-full resize-none rounded-md border border-transparent bg-transparent px-1.5 py-1 text-body text-neutral-800 outline-none placeholder:text-neutral-400"
          placeholder="描述你想写的内容，或让 Agent 修改当前文档…"
          @keydown.enter.exact.prevent="send"
        />
        <div class="mt-1 flex items-center justify-between">
          <span class="text-micro text-neutral-500">Enter 发送 · Shift+Enter 换行</span>
          <button
            class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-40"
            title="发送"
            :disabled="!prompt.trim()"
            @click="send"
          >
            <Send class="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  </aside>
</template>
