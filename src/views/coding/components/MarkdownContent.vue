<script setup lang="ts">
import { computed } from 'vue'
import { marked, Renderer, type Tokens } from 'marked'

const props = defineProps<{ content: string }>()

function codeLanguage({ lang, text }: Tokens.Code): string {
  const name = lang?.trim().split(/\s+/, 1)[0]
  // 语言名会直接进入 HTML，只接受常见语言标识符。
  if (name && /^[\w.+#-]+$/.test(name)) {
    if (/^(text|txt|plaintext)$/i.test(name)) return '纯文本'
    return name.toUpperCase()
  }
  if (/^\s*[\[{]/.test(text)) {
    try {
      JSON.parse(text)
      return 'JSON'
    } catch {
      // 流式回复中 JSON 可能尚未完整。
    }
  }
  return '纯文本'
}

class ChatRenderer extends Renderer {
  override code(token: Tokens.Code) {
    return `<div class="chat-code">
      <div class="chat-code-header">
        <span>${codeLanguage(token)}</span>
        <button type="button" class="chat-code-copy" aria-live="polite">复制代码</button>
      </div>
      ${super.code(token)}
    </div>\n`
  }
}

const html = computed(() =>
  marked.parse(props.content, { async: false, breaks: true, renderer: new ChatRenderer() }),
)

async function copyCode(event: MouseEvent) {
  const button = event.target
  if (!(button instanceof HTMLButtonElement) || !button.matches('.chat-code-copy')) return
  const code = button.closest('.chat-code')?.querySelector('pre > code')
  if (!code || button.disabled) return
  button.disabled = true
  try {
    // 去掉 Marked 为展示补上的末尾换行，保留代码缩进和空行。
    await navigator.clipboard.writeText((code.textContent ?? '').replace(/\n$/, ''))
    button.textContent = '已复制'
  } catch {
    button.textContent = '复制失败'
  }
  setTimeout(() => {
    button.textContent = '复制代码'
    button.disabled = false
  }, 1500)
}

// 链接外部打开由 main.ts 的全局 capture 监听统一处理（避免本地+全局重复触发开两次）。
</script>

<template>
  <div class="md-body" @click="copyCode" v-html="html" />
</template>

<style>
.md-body {
  font-size: 15px;
  line-height: 1.7;
  color: var(--color-neutral-800);
  word-break: break-word;
}
.md-body > *:first-child {
  margin-top: 0;
}
.md-body > *:last-child {
  margin-bottom: 0;
}
.md-body h1,
.md-body h2,
.md-body h3 {
  margin: 12px 0 6px;
  font-size: 16px;
  font-weight: 600;
  color: var(--color-neutral-900);
}
.md-body p {
  margin: 6px 0;
}
.md-body ul,
.md-body ol {
  margin: 6px 0;
  padding-left: 20px;
}
.md-body li {
  margin: 2px 0;
}
.md-body blockquote {
  margin: 8px 0;
  padding: 4px 12px;
  border-left: 3px solid var(--color-neutral-300);
  color: var(--color-neutral-500);
  background: var(--color-neutral-50);
  border-radius: 0 4px 4px 0;
}
.md-body code {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--color-neutral-100);
  border: 1px solid var(--color-line);
  font-family: Consolas, 'Courier New', monospace;
  font-size: 13.5px;
  word-break: break-all;
}
.md-body .chat-code {
  margin: 8px 0;
  overflow: hidden;
  border: 1px solid var(--color-line);
  border-radius: 10px;
  background: var(--color-surface-panel);
}
.md-body .chat-code-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 3px 6px 3px 12px;
  border-bottom: 1px solid var(--color-line);
  font-size: 12px;
  font-weight: 500;
  color: var(--color-neutral-600);
  user-select: none;
}
.md-body .chat-code-copy {
  flex: none;
  padding: 4px 8px;
  border-radius: 6px;
  cursor: pointer;
}
.md-body .chat-code-copy:hover {
  background: var(--color-surface-hover);
  color: var(--color-neutral-900);
}
.md-body pre {
  margin: 8px 0;
  padding: 10px 12px;
  border-radius: 6px;
  background: var(--color-surface-panel);
  overflow-x: auto;
}
.md-body .chat-code pre {
  margin: 0;
  background: var(--color-surface-raised);
  border-radius: 0;
}
.md-body pre code {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-neutral-800);
  font-size: 13.5px;
  word-break: normal;
}
.md-body table {
  margin: 8px 0;
  border-collapse: collapse;
  font-size: 13.5px;
}
.md-body th,
.md-body td {
  padding: 4px 12px;
  border: 1px solid var(--color-line);
}
.md-body th {
  background: var(--color-neutral-50);
  font-weight: 600;
}
.md-body a {
  color: light-dark(#2563eb, #93c5fd);
  word-break: break-all;
}
</style>
