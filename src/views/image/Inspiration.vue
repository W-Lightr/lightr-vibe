<script setup lang="ts">
import { ArrowUpRight } from 'lucide-vue-next'

const emit = defineEmits<{ choose: [prompt: string] }>()
const examples = [
  { name: '山间日出', style: '旅行海报', prompt: '复古旅行海报，太阳刚越过连绵的雪山，冷蓝色山峦层层叠叠，前景是细长的松树，橘粉色晨光，丝网印刷质感，无文字。' },
  { name: '午后青柠', style: '静物插画', prompt: '奶油色背景上的青柠苏打水，切开的柠檬片漂浮在冰块中，透明玻璃杯折射午后阳光，绿色叶片，清爽明快的平涂商业插画。' },
  { name: '月球来信', style: '科幻封面', prompt: '深紫色夜空下，巨大的环形行星悬在地平线上。一粒流星划过密集的星光，远处的山脉笼罩在粉紫薄雾中。梦幻科幻杂志封面，不含文字。' },
]
</script>

<template>
  <div class="mx-auto w-full max-w-[720px] px-5 py-8">
    <h2 class="text-center text-display font-semibold text-neutral-900">今天想画些什么？</h2>
    <p class="mt-2 mb-7 text-center text-body text-neutral-500">写下画面描述，或选择一张灵感卡片填入提示词</p>
    <div class="grid grid-cols-3 gap-3">
      <button v-for="(example, index) in examples" :key="example.name" :title="example.prompt"
        class="group overflow-hidden rounded-xl border border-line-subtle bg-surface-raised text-left shadow-elev-1 transition-transform hover:-translate-y-1 hover:shadow-elev-2"
        @click="emit('choose', example.prompt)">
        <svg viewBox="0 0 200 192" class="block w-full" aria-hidden="true">
          <g v-if="index === 0">
            <rect width="200" height="192" fill="#ffd1a7" />
            <circle cx="116" cy="76" r="40" fill="#fff2d5" />
            <path fill="#df8d76" d="M0 94 33 75 71 106 144 60 200 103V192H0Z" />
            <path fill="#72889f" d="M0 107 64 43 138 118 172 96 200 115V192H0Z" />
            <path fill="#ffe5cb" d="M33 74 64 43 104 84 71 68 63 75 59 62Z" />
            <path fill="#385778" d="M0 92 117 140 200 91V192H0Z" />
            <path fill="#203653" d="M0 123Q121 174 200 136V192H0Z" />
            <path v-for="i in 12" :key="i" fill="#152e46"
              :transform="'translate(' + (i * 19 - 20) + ' 192) scale(' + (0.44 + (i * 7 % 13) / 14) + ')'"
              d="M0 -68 -9 -39 -5 -41 -15 -19 -10 -22 -21 0H21L11 -22 15 -19 5 -41 9 -39Z" />
          </g>
          <g v-else-if="index === 1">
            <rect width="200" height="192" fill="#f3e5c3" />
            <path fill="#edd79e" d="M0 0H86L0 135ZM200 21V192H84Z" />
            <ellipse cx="124" cy="160" rx="72" ry="11" fill="#d8ba7e" />
            <path fill="#426650" d="M86 69Q13 80 17 22Q71 17 86 69M68 61Q40 -2 97 -10L95 61Z"/>
            <path stroke="#fffcde" stroke-width="6" d="M98 109 140 16" />
            <path fill="#aaa83b" stroke="#fffce1" stroke-width="5" d="M51 64H149L132 158H68Z" />
            <path fill="#e4d75d" d="M57 84H143L130 155H70Z" />
            <rect v-for="i in 3" :key="i" :x="78 + i % 2 * 33" :y="20 + i * 21" width="27" height="27" rx="5" fill="#fffde3" opacity=".67" transform="rotate(16 100 100)"/>
            <g v-for="(pos, i) in ['translate(67 61)','translate(140 144) scale(.82)']" :key="i" :transform="pos">
              <circle r="30" fill="#fffcc1" stroke="#839c36" stroke-width="4"/>
              <circle r="24" fill="#c5d75a" />
              <path v-for="n in 4" :key="n" d="M0 -26V26" stroke="#fffcc1" stroke-width="2" :transform="'rotate(' + n * 45 + ')'" />
            </g>
          </g>
          <g v-else>
            <rect width="200" height="192" fill="#352d60" />
            <circle v-for="n in 44" :key="n" :cx="n * n * 7 % 199" :cy="n * 29 % 127" :r="n % 3 ? 0.8 : 1.5" fill="#fff4dc"/>
            <path stroke="#fde2cf" d="M74 3 16 43" />
            <g transform="rotate(-24 110 83)">
              <circle cx="110" cy="83" r="47" fill="#f7bea7" />
              <path fill="#d98e98" d="M64 75Q136 121 157 83A47 47 0 0 1 64 75" />
              <path d="M64 74C-45 95 224 111 156 74" fill="none" stroke="#fff1cd" stroke-width="5"/>
            </g>
            <path fill="#ad8abf" d="M0 100 53 115 101 142 179 119 200 104V192H0Z" />
            <path fill="#725798" d="M0 169 84 124 122 146 200 122V192H0Z" />
            <path fill="#271e4a" d="M0 143Q122 191 200 140V192H0Z" />
          </g>
        </svg>
        <span class="flex items-center justify-between p-3">
          <span class="min-w-0">
            <span class="block truncate text-body font-medium text-neutral-900">{{ example.name }}</span>
            <span class="block truncate text-caption text-neutral-500">{{ example.style }}</span>
          </span>
          <ArrowUpRight class="hidden size-4 text-neutral-500 sm:block" />
        </span>
      </button>
    </div>
  </div>
</template>
