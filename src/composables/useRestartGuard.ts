import { onBeforeUnmount } from 'vue'

const eventName = 'lightr:before-update'

export function useRestartGuard(hasPendingChanges: () => boolean) {
  function check(event: Event) {
    let safe = false
    try {
      safe = !hasPendingChanges()
    } finally {
      if (!safe) event.preventDefault()
    }
  }
  window.addEventListener(eventName, check)
  onBeforeUnmount(() => window.removeEventListener(eventName, check))
}

export function canRestart() {
  return window.dispatchEvent(new Event(eventName, { cancelable: true }))
}
