# Implement — Office 伴生 MCP 打包收尾

## 执行顺序

1. `scripts/prepare-tauri-build.mjs`
   - 引入 `copyFileSync` / `mkdirSync`。
   - 计算 `targetTriple = triple || hostTriple()`，为空则退出。
   - 编译后复制四个伴生 MCP 到 `src-tauri/binaries/<name>-<triple>[.exe]`。
   - 校验目标文件存在。
   - 更新顶部注释：不再假设 Tauri 自动打包所有 bin。

2. `src-tauri/tauri.conf.json`
   - `bundle.externalBin` 增加：
     - `binaries/lightr-ask-mcp`
     - `binaries/lightr-browser-mcp`
     - `binaries/lightr-kb-mcp`
     - `binaries/lightr-office-mcp`

3. 验证
   - `pnpm build:tauri:prepare`。
   - 检查 `src-tauri/binaries` 四个 triple 文件。
   - `pnpm build`。
   - 可选：`pnpm build:tauri -- --debug --bundles nsis` 后检查安装包内容。

## 关键文件

- `scripts/prepare-tauri-build.mjs`
- `src-tauri/tauri.conf.json`

## 回滚点

- 移除 externalBin 四个条目与复制逻辑，回到仅 goose-acp 打包。
- 不影响开发模式。
