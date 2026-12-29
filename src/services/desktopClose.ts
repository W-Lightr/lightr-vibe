import { invoke } from '@tauri-apps/api/core'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { afterWindowChecks } from './updateService'

export type CloseBehavior = 'ask' | 'tray' | 'exit'
export type CloseChoice = Exclude<CloseBehavior, 'ask'>
export interface CloseSettings {
  behavior: CloseBehavior
  trayAvailable: boolean
}

export function closeSettings() {
  return invoke<CloseSettings>('close_settings')
}

export function setCloseBehavior(behavior: CloseBehavior) {
  return invoke<void>('set_close_behavior', { behavior })
}

export function listenForClose(request: (exit: boolean) => void) {
  return getCurrentWebviewWindow().listen<boolean>('desktop-close-request', event => request(event.payload === true))
}

export function listenForPreference(change: (behavior: CloseBehavior) => void) {
  return getCurrentWebviewWindow().listen<CloseBehavior>('close-behavior-changed', event => change(event.payload))
}

export function closeMain(behavior: CloseChoice, remember: boolean) {
  const apply = () => invoke<void>('close_main', { behavior, remember })
  return behavior === 'exit' ? afterWindowChecks(apply) : apply()
}
