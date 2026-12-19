// 引擎安装指引（非 npm 一键安装、或安装后仍有前置条件的引擎）。
// 纯静态文案：Agent 管理页在「安装与更新」上方展示，避免用户看到「未安装」却不知从哪装。
import type { EngineWire } from '../types/engine'

export interface InstallGuide {
  /** 一句话说明这个引擎该怎么来的 */
  summary: string
  /** 按顺序执行的步骤 */
  steps: string[]
  /** 启动命令（也是我们探测的入口） */
  command: string
  /** 额外注意（琥珀色提示） */
  note?: string
  /** 官方文档入口 */
  link?: { label: string; url: string }
}

const GUIDES: Partial<Record<EngineWire, InstallGuide>> = {
  zcode: {
    summary: 'npm 包只是 ACP 桥，真正干活的是官方 ZCode 运行时。',
    steps: [
      '安装官方 ZCode 并完成登录（或配置 Coding Plan Key）。',
      '准备 Node.js 22.5 以上版本，且该版本支持 node:sqlite（新版官方二进制默认支持）。',
      '全局安装桥：npm i -g zcode-acp-server。',
    ],
    command: 'zcode-acp-server server',
    note: '预检会单独检查 node:sqlite 与 ~/.zcode；两项任一失败，桥装好了也起不来。',
  },
  kiro: {
    summary: 'Amazon Kiro 的终端 Agent，使用厂商安装器提供的 CLI。',
    steps: ['使用 Kiro 官方安装器安装 kiro-cli 并登录。', '确认终端能直接运行 kiro-cli。'],
    command: 'kiro-cli acp',
    note: '本项目不做下载或更新，升级请走 Kiro 自带的更新方式。',
  },
  trae: {
    summary: '字节 TRAE CLI 2.0，使用厂商安装器提供的 CLI。',
    steps: ['使用 TRAE 官方安装器安装 traecli 并登录。', '确认终端能直接运行 traecli。'],
    command: 'traecli acp serve',
    note: '本项目不做下载或更新，升级请走 TRAE 自带的更新方式。',
  },
  minimax_code: {
    summary: 'MiniMax 的原生编码 Agent，使用厂商安装器提供的 mcode。',
    steps: ['使用 MiniMax 官方安装器安装 mcode 并登录。', '确认终端能直接运行 mcode。'],
    command: 'mcode acp',
    note: '安装与更新都留在 MiniMax 官方安装器里。',
  },
  cursor: {
    summary: 'Cursor 的 Agent CLI（cursor-agent），不通过 npm 分发。',
    steps: ['安装 Cursor，并按其文档启用 / 安装 cursor-agent。', '确认终端能直接运行 cursor-agent。'],
    command: 'cursor-agent acp',
    note: '首次使用需在 Cursor 中完成登录。',
  },
  open_claw: {
    summary: '自托管的个人 AI 助手，原生支持 ACP。',
    steps: ['npm i -g openclaw。', '按 OpenClaw 文档完成初始化与登录。'],
    command: 'openclaw acp',
    note: 'OpenClaw 拒绝会话级 MCP：选择它时应用不会注入内置工具与用户 MCP。',
  },
  qoder: {
    summary: '阿里 Qoder 编码 Agent（原生 ACP）。',
    steps: ['npm i -g @qoder-ai/qodercli。', '在终端完成 Qoder 登录。'],
    command: 'qoder --acp',
  },
  deepseek: {
    summary: 'DeepSeek Harness 的 ACP 适配器。',
    steps: ['npm i -g deepseek-acp。', '按 DeepSeek Harness 文档配置 API Key / 账号。'],
    command: 'deepseek-acp',
  },
  command_code: {
    summary: 'Command Code 终端编码 Agent（原生 ACP）。',
    steps: ['npm i -g command-code。', '在终端完成登录。'],
    command: 'command-code acp',
  },
}

export function installGuide(engine: EngineWire): InstallGuide | null {
  return GUIDES[engine] ?? null
}

/** 不用 npm 安装的引擎（厂商 CLI / 内置 / 二进制）：不展示「一键安装」。 */
const NON_NPM_ENGINES = new Set<EngineWire>([
  'lightr_agent',
  'cursor',
  'kiro',
  'trae',
  'minimax_code',
])

export function isNpmInstallable(engine: EngineWire): boolean {
  return !NON_NPM_ENGINES.has(engine)
}
