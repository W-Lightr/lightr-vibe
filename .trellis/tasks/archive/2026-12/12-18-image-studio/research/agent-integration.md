# Research: 生图 MCP 接入

- Query: 如何让 Agent 复用生图服务，限制付费调用并打包验证？
- Scope: internal，仓库源码与项目规范
- Date: 2026-12-18

## Findings

### 服务和工具边界

- `src-tauri/src/acp.rs:1811–1839,1898–1950,3325,3357` 在新建与加载会话时合并内置和用户 MCP。可仿照 Office 独立注册 `lightr-image-mcp`，启用条件使用生图工具开关和有效渠道，避免依赖活动文档。切换配置后，已存在会话需要验证重连行为。
- `src-tauri/src/bin/lightr_office_mcp.rs:74–105,168` 处理 stdio 握手、工具定义和调用白名单。建议提供 `image_generate`，只接受提示词、受限参数和授权素材 ID。通过主进程共享工作台的渠道、任务与历史，返回记录 ID、状态和可用的图片路径。长任务可增加按 ID 查询状态的工具。渠道密钥、任意目标地址及任意读写路径均不进入工具参数。
- `src-tauri/src/acp/companion_bridge.rs:24–43,111–149,161–211,343–344` 管理按连接及工具类别区分的令牌、分派及 16 MiB 请求上限。新增独立类别时同步注册、注销、工具映射和分派。参考 `:373–498` 测试错误令牌、跨类别及注销后的拒绝。前端命令注册示例见 `src-tauri/src/lib.rs:145–159`。

### 付费调用风险

- `src-tauri/src/acp.rs:921–945,3077,3809–3810` 表明无头自动化复用普通 MCP 且会自动答复审批，子会话也复用注册函数。建议显式限定允许的交互会话，并在实际提交前再次检查授权和数量上限，避免停用后旧会话继续扣费。
- `src/composables/useAcpPermission.ts:62–78,119–128` 仅处理引擎发出的权限请求。自动模式或已记住的允许优先于计划模式判断，Office 窗口单独处理。生图应按有副作用的操作处理。若要求逐次确认或计划模式强制禁用，须在服务端落实并验证拒绝时未请求供应商，桥接令牌无法证明用户已同意付费。

### 打包与验证

- 参照 `src-tauri/Cargo.toml:40–41` 新增二进制，更新 `tauri-dev.bat:14`、`scripts/prepare-tauri-build.mjs:88–107` 的编译及复制清单和 `src-tauri/tauri.conf.json:30–35`。Windows 保持 `src-tauri/tauri.windows.conf.json:3` 仅列 goose-acp，以免重复打包。Linux、macOS 验证目标三元组文件。
- 建议执行 `pnpm build`、`cargo check --manifest-path src-tauri/Cargo.toml --all-targets`、`cargo test --manifest-path src-tauri/Cargo.toml`。参照 `package.json:15–16` 的 MCP 冒烟脚本，新增独立测试覆盖握手、工具枚举、中文提示词、拒绝与成功路径，使用模拟供应商核对请求次数与广场记录。用 `pnpm build:tauri` 验证安装后可定位伴生程序。
- 相关规范为 `.trellis/spec/frontend/tauri-bridge.md:2344–2362,3007–3010,3068–3084` 和 `.trellis/spec/frontend/quality-guidelines.md`。外部资料未使用，范围限项目现状。

## Caveats / Not Found

未运行打包或实费调用。不同引擎是否发起审批、等待工具的超时上限、自动化是否开放生图均需按最终产品范围验证。
