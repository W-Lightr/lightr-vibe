// 模型名 → 品牌图标（public/logos/<brand>.svg，LobeHub 图标集）。
// 单一来源：对话输入框与空白首页共用，避免两处关键字表漂移。

/** 模型短名：取 value 末段（去掉 provider 前缀），无则原样 */
export function shortModelName(value: string): string {
  const idx = value.lastIndexOf('/')
  return idx >= 0 ? value.slice(idx + 1) : value
}

/** 品牌关键字：顺序即优先级（先命中先用） */
const LOGO_RULES: { keys: string[]; file: string }[] = [
  { keys: ['claude', 'anthropic'], file: 'anthropic' },
  { keys: ['qwen', 'qwq', 'tongyi', '通义'], file: 'qwen' },
  { keys: ['gemini', 'gemma', 'google', 'gemma'], file: 'google' },
  { keys: ['deepseek'], file: 'deepseek' },
  { keys: ['moonshot', 'kimi'], file: 'moonshotai' },
  { keys: ['mistral', 'mixtral'], file: 'mistralai' },
  { keys: ['grok', 'xai'], file: 'xai' },
  { keys: ['nvidia'], file: 'nvidia' },
  { keys: ['perplexity'], file: 'perplexity' },
  { keys: ['zhipu', 'glm', 'chatglm'], file: 'zhipu' },
  { keys: ['ollama'], file: 'ollama' },
  { keys: ['llama', 'meta'], file: 'meta' },
  { keys: ['gpt', 'openai', 'o1', 'o3', 'o4', 'chatgpt'], file: 'openai' },
]

/** 命中品牌 → `/logos/<file>.svg`；未命中 → null（调用方回退 lucide 通用图标） */
export function modelLogo(value: string, label?: string): string | null {
  const key = `${value} ${label ?? ''}`.toLowerCase()
  for (const rule of LOGO_RULES) {
    if (rule.keys.some((k) => key.includes(k))) return `/logos/${rule.file}.svg`
  }
  return null
}
