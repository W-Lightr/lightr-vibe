import { satelliteWindow } from './satelliteWindow'

export const IMAGE_WINDOW_LABEL = 'image-window'

const open = satelliteWindow({
  label: IMAGE_WINDOW_LABEL,
  title: 'AI 生图',
  width: 1320,
  height: 880,
  minWidth: 1050,
  minHeight: 680,
})

/** 浏览器返回 false，由调用方回退到页内 /image。 */
export function openImageWindow(): Promise<boolean> {
  return open()
}
