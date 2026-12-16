import { languages } from 'monaco-editor'

// Monaco 没有内置 TOML，补充常用的表头、键、值和注释高亮。
languages.register({ id: 'toml', extensions: ['.toml'], filenames: ['Cargo.lock'] })
languages.setMonarchTokensProvider('toml', {
  tokenizer: {
    root: [
      [/^\s*\[\[?.+?\]\]?(?=\s*(?:#|$))/, 'metatag'],
      [/#.*$/, 'comment'],
      [/[\w.-]+(?=\s*=)/, 'key'],
      [/"""/, 'string', '@basic'],
      [/'''/, 'string', '@literal'],
      [/"(?:[^"\\]|\\.)*"|'[^']*'/, 'string'],
      [/\b(?:true|false)\b/, 'keyword'],
      [/[+-]?\d[\w.:+-]*/, 'number'],
      [/[=,{}\[\]]/, 'delimiter'],
    ],
    basic: [
      [/"""/, 'string', '@pop'],
      [/\\./, 'string.escape'],
      [/./, 'string'],
    ],
    literal: [
      [/'''/, 'string', '@pop'],
      [/./, 'string'],
    ],
  },
})

// 只索引注册信息，具体语言的分词器仍由 Monaco 按需加载。
const filenames = new Map<string, string>()
const extensions = new Map<string, string>()
for (const { id, filenames: names, extensions: suffixes } of languages.getLanguages()) {
  for (const name of names ?? []) filenames.set(name.toLowerCase(), id)
  for (const suffix of suffixes ?? []) extensions.set(suffix.toLowerCase(), id)
}

const aliases = new Map([
  ['.vue', 'html'], ['.svelte', 'html'],
  ['.jsonc', 'json'], ['.jsonl', 'json'], ['.json5', 'json'],
  ['.pyi', 'python'], ['.zsh', 'shell'], ['.bashrc', 'shell'], ['.zshrc', 'shell'],
  ['.cmd', 'bat'], ['.conf', 'ini'], ['.cfg', 'ini'], ['.env', 'ini'],
])

export function languageByPath(path: string): string {
  const name = path.split(/[\\/]/).pop()?.toLowerCase() ?? ''
  if (name.startsWith('.env.')) return 'ini'
  if (name.startsWith('dockerfile.')) return 'dockerfile'
  const exact = filenames.get(name)
  if (exact) return exact
  const dot = name.lastIndexOf('.')
  if (dot < 0) return 'plaintext'
  const suffix = name.slice(dot)
  return aliases.get(suffix) ?? extensions.get(suffix) ?? 'plaintext'
}
