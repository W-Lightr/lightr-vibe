import { AudioLines, BookOpen, Bot, FileText, Image, Languages, ListTodo, Mic, ScanText, Scissors, Video, Zap } from 'lucide-vue-next'
import type { WorkbenchTarget } from '../../utils/workbenchWindow'
import officeArt from '../../assets/workbench/office.webp'
import knowledgeArt from '../../assets/workbench/knowledge.webp'
import automationArt from '../../assets/workbench/automations.webp'
import imageArt from '../../assets/workbench/image.webp'
import videoArt from '../../assets/workbench/video.webp'
import tasksArt from '../../assets/workbench/tasks.webp'
import agentArt from '../../assets/workbench/agent.webp'

export interface WorkbenchTool {
  id: string
  name: string
  summary: string
  category: '图像' | '视频' | '声音' | '文本' | '效率'
  icon: typeof Bot
  color: string
  artwork?: string
  target?: WorkbenchTarget
}

// Give a tool a navigation target when its workspace is ready. Both views use this list.
export const tools: WorkbenchTool[] = [
  { id: 'office', name: '文档创作', summary: '文档、表格与演示', category: '效率', icon: FileText, color: '#326ac4', artwork: officeArt, target: 'office' },
  { id: 'image', name: 'AI 生图', summary: '文生图、参考图编辑与生图广场', category: '图像', icon: Image, color: '#7856b5', artwork: imageArt, target: 'image' },
  { id: 'video', name: 'AI 生视频', summary: '文字或图片生成视频', category: '视频', icon: Video, color: '#bb486f', artwork: videoArt },
  { id: 'tts', name: '语音合成', summary: 'TTS 文本转语音与配音', category: '声音', icon: AudioLines, color: '#187d76' },
  { id: 'stt', name: '语音转文字', summary: '录音转写与会议记录', category: '声音', icon: Mic, color: '#aa5b33' },
  { id: 'ocr', name: '文字识别', summary: 'OCR 提取图片里的文字', category: '文本', icon: ScanText, color: '#396eb3' },
  { id: 'translate', name: 'AI 翻译', summary: '多语言翻译与原文对照', category: '文本', icon: Languages, color: '#805630' },
  { id: 'cutout', name: '智能抠图', summary: '分离主体与背景', category: '图像', icon: Scissors, color: '#aa5076' },
  { id: 'knowledge', name: '知识库', summary: '导入资料，加工整理', category: '效率', icon: BookOpen, color: '#16786c', artwork: knowledgeArt, target: 'knowledge' },
  { id: 'agent', name: 'Agent 管理', summary: '模型配置与默认值', category: '效率', icon: Bot, color: '#435aa0', artwork: agentArt, target: 'agent' },
  { id: 'automations', name: '自动化', summary: '定时任务与执行计划', category: '效率', icon: Zap, color: '#9a611b', artwork: automationArt, target: 'automations' },
  { id: 'tasks', name: '任务中心', summary: '运行状态与项目待办', category: '效率', icon: ListTodo, color: '#5e6291', artwork: tasksArt, target: 'tasks' },
]

export const homeApps = ['office', 'knowledge', 'automations', 'image', 'video', 'tasks']
  .flatMap(id => tools.filter(tool => tool.id === id))
