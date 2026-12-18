// 设置窗口统一入口，兼容原来的无参调用。
import { satelliteWindow } from './satelliteWindow'

export const SETTINGS_WINDOW_LABEL = 'settings-window'
export const SECTION_EVENT = 'workbench:settings-section'
export type SettingsTarget = 'agent' | 'knowledge' | 'image'

const open = satelliteWindow({
  label: SETTINGS_WINDOW_LABEL,
  title: '设置',
  width: 1100,
  height: 760,
  minWidth: 900,
  minHeight: 600,
})

/** 浏览器返回 false，由调用方回退到页内 /settings。 */
export function openSettingsWindow(section?: SettingsTarget): Promise<boolean> {
  return section ? open(`section=${section}`, SECTION_EVENT, section) : open()
}
