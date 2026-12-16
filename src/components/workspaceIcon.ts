import {
  Atom, BookOpenText, Braces, CodeXml, Container, Database, FileCog, FileKey,
  FilePenLine, FileScan, FileText, GitBranch, Globe, ListTree, Lock, Logs,
  Package, Palette, Table, Terminal, Coffee, PenTool,
} from 'lucide-vue-next'
import type { Component } from 'vue'

type Icon = { fg: string } & ({ icon: Component } | { label: string })

const extensions = new Map<string, Icon>()

function register(types: string, icon: Icon) {
  for (const ext of types.split(' ')) extensions.set(ext, icon)
}

register('txt text', { icon: FileText, fg: 'text-teal-600' })
register('md markdown mdx', { icon: BookOpenText, fg: 'text-blue-500' })
register('log', { icon: Logs, fg: 'text-slate-500' })
register('json jsonc json5 jsonl', { icon: Braces, fg: 'text-amber-600' })
register('yaml yml', { icon: ListTree, fg: 'text-rose-500' })
register('ini cfg conf toml', { icon: FileCog, fg: 'text-slate-500' })
register('env', { icon: FileKey, fg: 'text-amber-600' })
register('lock', { icon: Lock, fg: 'text-slate-500' })
register('js mjs cjs', { label: 'JS', fg: 'text-yellow-700' })
register('ts mts cts', { label: 'TS', fg: 'text-blue-600' })
register('jsx tsx', { icon: Atom, fg: 'text-cyan-600' })
register('vue', { label: 'V', fg: 'text-emerald-600' })
register('html htm', { icon: Globe, fg: 'text-orange-600' })
register('xml', { icon: CodeXml, fg: 'text-orange-500' })
register('css less scss sass', { icon: Palette, fg: 'text-violet-500' })
register('rs', { label: 'Rs', fg: 'text-orange-700' })
register('py pyw pyi', { label: 'Py', fg: 'text-blue-700' })
register('go', { label: 'Go', fg: 'text-cyan-700' })
register('java', { icon: Coffee, fg: 'text-red-600' })
register('c h', { label: 'C', fg: 'text-blue-700' })
register('cpp cc cxx hpp', { label: 'C++', fg: 'text-indigo-600' })
register('php', { label: 'PHP', fg: 'text-indigo-600' })
register('rb', { label: 'Rb', fg: 'text-red-600' })
register('cs', { label: 'C#', fg: 'text-purple-600' })
register('sh bash zsh ps1 bat cmd', { icon: Terminal, fg: 'text-emerald-600' })
register('sql db sqlite sqlite3', { icon: Database, fg: 'text-sky-600' })
register('pdf', { icon: FileScan, fg: 'text-rose-500' })
register('doc docx odt rtf', { icon: FilePenLine, fg: 'text-blue-600' })
register('csv tsv', { icon: Table, fg: 'text-green-600' })
register('svg', { icon: PenTool, fg: 'text-amber-600' })

export function workspaceIcon(name: string, ext: string): Icon | undefined {
  if (name === '.env' || name.startsWith('.env.')) return extensions.get('env')
  if (name === '.gitignore' || name === '.gitattributes') return { icon: GitBranch, fg: 'text-orange-600' }
  if (name === 'dockerfile') return { icon: Container, fg: 'text-blue-500' }
  if (name === 'package.json') return { icon: Package, fg: 'text-red-500' }
  return extensions.get(ext)
}
