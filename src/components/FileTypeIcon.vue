<script setup lang="ts">
// 文件类型图标：按扩展名显示对应格式的图标与彩色角标（PDF/DOC/XLS/PPT…）。
// 风格：柔和底色方块 + 单色线性图标，保持 Codex 式黑白灰界面里的少量格式色。
import { workspaceIcon } from './workspaceIcon'
import { computed } from 'vue'
import {
  File,
  FileArchive,
  FileCode,
  FileImage,
  FileMusic,
  FilePlay,
  FileSpreadsheet,
  FileText,
  Folder,
  Presentation,
} from 'lucide-vue-next'
import type { Component } from 'vue'

interface Kind {
  icon: Component
  fg: string
  bg: string
  badge?: string
}

const props = withDefaults(
  defineProps<{
    name: string
    type: 'file' | 'directory'
    size?: 'sm' | 'md' | 'inline' | 'dense'
  }>(),
  { size: 'md' },
)

const WORD = ['doc', 'docx', 'docm', 'dot', 'dotx', 'dotm', 'odt', 'rtf']
const SHEET = ['xls', 'xlsx', 'xlsm', 'xlsb', 'ods', 'csv', 'tsv']
const SLIDES = ['ppt', 'pptx', 'pptm', 'pps', 'ppsx', 'ppsm', 'pot', 'potx', 'potm', 'odp']
const IMAGE = ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg', 'tif', 'tiff', 'heic']
const ARCHIVE = ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz']
const AUDIO = ['mp3', 'wav', 'flac', 'm4a', 'ogg', 'aac']
const VIDEO = ['mp4', 'mov', 'mkv', 'avi', 'webm']
const CODE = [
  'rs', 'ts', 'tsx', 'js', 'jsx', 'py', 'go', 'java', 'c', 'h', 'cpp', 'hpp', 'cs',
  'rb', 'php', 'sh', 'ps1', 'sql', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'xml',
  'html', 'htm', 'css', 'scss', 'vue',
]
const TEXT = ['md', 'markdown', 'txt', 'text', 'log', 'ini', 'cfg', 'conf', 'env']

const KINDS: Record<string, Kind> = {
  pdf: { icon: FileText, fg: 'text-rose-500', bg: 'bg-rose-50', badge: 'bg-rose-500' },
  word: { icon: FileText, fg: 'text-blue-500', bg: 'bg-blue-50', badge: 'bg-blue-500' },
  sheet: { icon: FileSpreadsheet, fg: 'text-emerald-600', bg: 'bg-emerald-50', badge: 'bg-emerald-600' },
  slides: { icon: Presentation, fg: 'text-orange-500', bg: 'bg-orange-50', badge: 'bg-orange-500' },
  image: { icon: FileImage, fg: 'text-violet-500', bg: 'bg-violet-50', badge: 'bg-violet-500' },
  archive: { icon: FileArchive, fg: 'text-amber-600', bg: 'bg-amber-50', badge: 'bg-amber-600' },
  audio: { icon: FileMusic, fg: 'text-pink-500', bg: 'bg-pink-50', badge: 'bg-pink-500' },
  video: { icon: FilePlay, fg: 'text-indigo-500', bg: 'bg-indigo-50', badge: 'bg-indigo-500' },
  code: { icon: FileCode, fg: 'text-sky-600', bg: 'bg-sky-50', badge: 'bg-sky-600' },
  text: { icon: FileText, fg: 'text-neutral-500', bg: 'bg-neutral-100', badge: 'bg-neutral-500' },
  folder: { icon: Folder, fg: 'text-amber-500', bg: 'bg-amber-50' },
  other: { icon: File, fg: 'text-neutral-500', bg: 'bg-neutral-100', badge: 'bg-neutral-500' },
}

const fileName = computed(() => props.name.split(/[\\/]/).pop()?.toLowerCase() ?? '')
const extension = computed(() => {
  const name = fileName.value
  const index = name.lastIndexOf('.')
  return index > 0 ? name.slice(index + 1) : ''
})

const kind = computed<Kind>(() => {
  if (props.type === 'directory') return KINDS.folder
  const ext = extension.value
  if (ext === 'pdf') return KINDS.pdf
  if (WORD.includes(ext)) return KINDS.word
  if (SHEET.includes(ext)) return KINDS.sheet
  if (SLIDES.includes(ext)) return KINDS.slides
  if (IMAGE.includes(ext)) return KINDS.image
  if (ARCHIVE.includes(ext)) return KINDS.archive
  if (AUDIO.includes(ext)) return KINDS.audio
  if (VIDEO.includes(ext)) return KINDS.video
  if (CODE.includes(ext)) return KINDS.code
  if (TEXT.includes(ext)) return KINDS.text
  return KINDS.other
})

// 工作区的紧凑图标没有扩展名角标，用图形和颜色区分常见格式。
const inlineSize = computed(() => props.size === 'dense' ? 'h-3.5 w-3.5' : 'h-4 w-4')
const inlineIcon = computed(() =>
  props.type === 'directory' ? KINDS.folder : workspaceIcon(fileName.value, extension.value) ?? kind.value,
)

const badge = computed(() => {
  if (props.type === 'directory') return ''
  const ext = extension.value
  if (!ext) return ''
  return ext.length <= 4 ? ext.toUpperCase() : ext.slice(0, 4).toUpperCase()
})

const tileClass = computed(() =>
  props.size === 'sm' ? 'h-9 w-9 rounded-lg' : 'h-12 w-12 rounded-xl',
)
const iconClass = computed(() => (props.size === 'sm' ? 'h-4 w-4' : 'h-6 w-6'))
</script>

<template>
  <template v-if="size === 'inline' || size === 'dense'">
    <svg
      v-if="'label' in inlineIcon"
      viewBox="0 0 16 16"
      class="shrink-0"
      :class="[inlineSize, inlineIcon.fg]"
      aria-hidden="true"
    >
      <rect x="0.5" y="0.5" width="15" height="15" rx="3" fill="currentColor" />
      <text
        x="8" y="8.5" text-anchor="middle" dominant-baseline="central"
        :font-size="inlineIcon.label.length > 2 ? 6.5 : 10"
        font-weight="700" fill="white"
      >{{ inlineIcon.label }}</text>
    </svg>
    <component v-else :is="inlineIcon.icon" class="shrink-0" :class="[inlineSize, inlineIcon.fg]" aria-hidden="true" />
  </template>
  <div
    v-else
    class="relative flex shrink-0 items-center justify-center"
    :class="[tileClass, kind.bg]"
  >
    <component :is="kind.icon" :class="[iconClass, kind.fg]" />
    <span
      v-if="badge && kind.badge"
      class="absolute -right-1 -bottom-1 rounded px-1 py-px text-[9px] leading-3 font-semibold text-white ring-2 ring-white"
      :class="kind.badge"
    >
      {{ badge }}
    </span>
  </div>
</template>
