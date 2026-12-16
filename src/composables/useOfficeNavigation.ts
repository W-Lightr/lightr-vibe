// 首次打开和浏览器历史来自路由；已有桌面窗口直接接收事件，重复 id 也要激活标签。
import { onBeforeUnmount, watch } from 'vue'
import { useRoute } from 'vue-router'
import { OFFICE_OPEN_EVENT } from '../utils/officeWindow'

/** 在 Office 工作区初始化标签状态后调用，回调由工作区负责校验文档是否仍存在。 */
export function useOfficeNavigation(openById: (id: string) => void): void {
  const route = useRoute()
  function open(id: unknown) {
    if (typeof id === 'string' && id) openById(id)
  }
  function onOpen(event: Event) {
    if (event instanceof CustomEvent) open(event.detail)
  }
  watch(() => route.query.docId, open, { immediate: true })
  window.addEventListener(OFFICE_OPEN_EVENT, onOpen)
  onBeforeUnmount(() => window.removeEventListener(OFFICE_OPEN_EVENT, onOpen))
}
