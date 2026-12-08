<script setup lang="ts">
// 图片大图预览：遮罩层 + 点空白 / Esc 关闭。
// 输入框里的待发送图片与已发送消息里的图片共用这一层，避免两处样式漂移。
//
// 动效：遮罩淡入、图片轻微放大淡入；关闭反向。用本地 shown 保住离场时的图片，
// 父组件把 image 置空后，离场动画期间仍能正常渲染（不会出现空 src）。
import { onBeforeUnmount, ref, watch } from 'vue'
import { X } from 'lucide-vue-next'
import type { MessageImage } from '../../../types/session'

const props = defineProps<{ image: MessageImage | null }>()
const emit = defineEmits<{ close: [] }>()

/** 离场动画期间继续持有最后一张图 */
const shown = ref<MessageImage | null>(props.image)
/** 显隐单独用 open：父组件把 image 置空后先播离场动画，播完再释放 shown */
const open = ref(!!props.image)

function onAfterLeave() {
  shown.value = null
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close')
}

watch(
  () => props.image,
  (img) => {
    if (img) {
      shown.value = img
      open.value = true
      window.addEventListener('keydown', onKeydown)
    } else {
      open.value = false
      window.removeEventListener('keydown', onKeydown)
    }
  },
)
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <Transition name="lightbox" @after-leave="onAfterLeave">
      <div
        v-if="open"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-8"
        @click.self="emit('close')"
      >
        <div class="lightbox-panel relative">
          <img
            :src="shown?.dataUrl"
            :alt="shown?.name"
            class="max-h-[85vh] max-w-[90vw] rounded-lg bg-white object-contain shadow-2xl"
          />
          <button
            type="button"
            class="absolute -top-3 -right-3 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-white text-neutral-600 shadow-lg transition-colors hover:text-neutral-900"
            title="关闭（Esc）"
            @click="emit('close')"
          >
            <X class="h-4 w-4" />
          </button>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
/* 遮罩：淡入稍慢、淡出略快，避免关掉时拖沓 */
.lightbox-enter-active {
  transition: opacity 200ms ease-out;
}
.lightbox-leave-active {
  transition: opacity 160ms ease-in;
}
.lightbox-enter-from,
.lightbox-leave-to {
  opacity: 0;
}

/* 图片：从 0.92 缓放 + 淡入，缓动曲线前段更柔和，不会「啪」地弹出来 */
.lightbox-enter-active .lightbox-panel {
  transition:
    transform 240ms cubic-bezier(0.22, 0.61, 0.36, 1),
    opacity 200ms ease-out;
}
.lightbox-leave-active .lightbox-panel {
  transition:
    transform 160ms ease-in,
    opacity 160ms ease-in;
}
.lightbox-enter-from .lightbox-panel,
.lightbox-leave-to .lightbox-panel {
  transform: scale(0.92);
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .lightbox-enter-active,
  .lightbox-leave-active,
  .lightbox-enter-active .lightbox-panel,
  .lightbox-leave-active .lightbox-panel {
    transition-duration: 1ms;
  }
}
</style>
