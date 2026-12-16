// 独立 Office 窗口只接收文档 id，内容与标题仍由草稿和最近记录服务读取。
import { satelliteWindow } from './satelliteWindow'

export const OFFICE_WINDOW_LABEL = 'office-window'
export const OFFICE_OPEN_EVENT = 'workbench:office-open'

const open = satelliteWindow({
  label: OFFICE_WINDOW_LABEL,
  title: '文档创作',
  width: 1280,
  height: 860,
  minWidth: 1000,
  minHeight: 680,
})

/** 浏览器返回 false，由调用方回退到页内 /office。 */
export function openOfficeWindow(docId?: string): Promise<boolean> {
  return docId ? open(`docId=${encodeURIComponent(docId)}`, OFFICE_OPEN_EVENT, docId) : open()
}
