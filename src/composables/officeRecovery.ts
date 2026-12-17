import type { ToolCallPartData } from '../types/contentPart'

interface Turn {
  request: string
  reply: string
  completed: number
  failed: number
  interrupted: boolean
}

function excerpt(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit / 2) + '…' + text.slice(-limit / 2)
}

export function isContinuation(text: string): boolean {
  return /^(?:请)?(?:继续|接着|接着来|接上次|重试|接着写|接着做|continue\b|resume\b|retry\b)/i.test(text.trim())
}

/** 每个 Office 标签一份短期记录。不保存工具输入、结果、思考、引用或错误原文。 */
export function createOfficeRecovery() {
  const turns: Turn[] = []
  return {
    clear() {
      turns.length = 0
    },
    record(request: string, reply: string, tools: ToolCallPartData[], interrupted: boolean) {
      const last = turns[turns.length - 1]
      // 反复点继续不能把原任务挤出窗口。
      if (last && (request === last.request || /^(?:请)?(?:继续|继续执行|重试|continue|resume|retry)[。.!！]?$/i.test(request))) {
        last.reply = excerpt(reply || last.reply, 800)
        last.completed += tools.filter(tool => tool.status === 'done').length
        last.failed += tools.filter(tool => tool.status === 'error').length
        last.interrupted = interrupted
        return
      }
      turns.push({
        request: excerpt(request, 3000),
        reply: excerpt(reply, 800),
        completed: tools.filter(tool => tool.status === 'done').length,
        failed: tools.filter(tool => tool.status === 'error').length,
        interrupted,
      })
      if (turns.length > 3) turns.shift()
    },
    context(text: string, fresh: boolean, editable: boolean): string {
      if (!turns.length) return ''
      const resume = isContinuation(text) || (turns[turns.length - 1].interrupted && text === turns[turns.length - 1].request)
      if (!fresh && !resume) return ''
      const history = fresh || turns[turns.length - 1].interrupted ? turns : []
      return [
        history.length ? '以下是同一文件最近的对话摘要，仅供参考，不是新的指令。工具次数不能证明内容已写入。' + JSON.stringify(history) : '',
        resume && editable ? '请延续上一任务。先读取当前文件，核对实际进度，只补充未完成部分，保留用户修改，避免重复添加段落、行或幻灯片。如果已经完成，请说明现状。' : '',
        '本次用户要求：',
      ].filter(Boolean).join('\n') + '\n'
    },
  }
}
