# Office 伴生 MCP 打包收尾

## Goal

确保安装包包含 `lightr-ask-mcp` / `lightr-browser-mcp` / `lightr-kb-mcp` / `lightr-office-mcp`，安装后 Lightr Agent 的 Office 工具链可用。

## Background / 已确认事实

- Tauri v2 只把 `bundle.externalBin` 列出的二进制打进安装包。
- 当前 `tauri.conf.json` 的 `externalBin` 只有 `binaries/goose-acp`。
- `prepare-tauri-build.mjs` 会编译四个伴生 MCP 到 `target/release`，但没有复制到 `src-tauri/binaries`。
- 运行时 `ask_bin_path` / `office_bin_path` 优先在主程序同目录查找。
- 开发模式下伴生进程在 `target/debug` 同目录，所以之前实机测试能工作；安装包可能缺失。

## Requirements

- R1：`prepare-tauri-build.mjs` 编译四个伴生 MCP 后，复制为 `src-tauri/binaries/<name>-<target-triple>[.exe]`。
- R2：`tauri.conf.json` 的 `bundle.externalBin` 增加四个伴生 MCP。
- R3：保留 `goose-acp` 现有打包逻辑。
- R4：构建脚本在复制后校验目标文件存在。
- R5：不改变开发模式 `tauri-dev.bat` 的伴生进程路径。
- R6：`pnpm build:tauri:prepare` 成功，`src-tauri/binaries` 出现四个带 triple 的文件。

## Acceptance Criteria

- [x] AC1：`pnpm build:tauri:prepare` 后 `src-tauri/binaries` 包含四个伴生 MCP 的 triple 文件。
- [x] AC2：`tauri.conf.json` 的 externalBin 包含四个伴生 MCP。
- [x] AC3：`cargo build` / `pnpm build` 无回归。
- [x] AC4：文档说明安装包路径与运行时查找路径一致。
- [x] AC5：Tauri 打包流程不再依赖“自动打包所有 bin”的隐含假设。

## 实施记录

- 伴生进程编译会触发主 crate 的 `tauri-build` externalBin 校验，此时文件尚未复制。
  脚本用临时 `TAURI_CONFIG`（只保留 goose-acp）编译伴生进程，复制完成后再由
  正式配置打包；否则干净工作区必然失败。
- `pnpm build:tauri:prepare` 实跑通过：四个伴生 MCP 已复制为
  `src-tauri/binaries/<name>-x86_64-pc-windows-msvc.exe`，ask/browser smoke 通过。
- `src-tauri/binaries/` 已在 `.gitignore`，产物不入库。
- 规格已同步：`.trellis/spec/frontend/tauri-bridge.md`「打包链（externalBin）」。

## Out of Scope

- 实际生成并安装 NSIS 安装包（可选验证）。
- macOS/Linux 实机安装验证。
- 伴生进程签名/公证。
