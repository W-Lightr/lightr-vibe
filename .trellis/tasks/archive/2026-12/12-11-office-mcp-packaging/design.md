# Design — Office 伴生 MCP 打包收尾

## 问题

Tauri 只打包 `bundle.externalBin` 中的二进制。现有伴生 MCP 仅在 `target/release` 生成，没有进入安装包；开发模式因主程序与伴生进程同在 `target/debug` 而“看起来正常”。

## 方案

1. `prepare-tauri-build.mjs` 编译四个伴生 MCP 后，复制到：
   ```text
   src-tauri/binaries/<name>-<target-triple>[.exe]
   ```
2. `tauri.conf.json`：
   ```json
   "externalBin": [
     "binaries/goose-acp",
     "binaries/lightr-ask-mcp",
     "binaries/lightr-browser-mcp",
     "binaries/lightr-kb-mcp",
     "binaries/lightr-office-mcp"
   ]
   ```
3. Tauri 打包时会把 externalBin 放到主程序同目录（Windows 安装目录 / macOS Contents/MacOS / Linux usr/bin），与 `*_bin_path` 的查找策略一致。

## 构建脚本

```js
const targetTriple = triple || hostTriple()
const binariesDir = path.join(tauriDir, 'binaries')
mkdirSync(binariesDir, { recursive: true })
for (const name of companionBins) {
  const built = path.join(releaseDir, `${name}${exeSuffix}`)
  const dest = path.join(binariesDir, `${name}-${targetTriple}${exeSuffix}`)
  copyFileSync(built, dest)
}
```

- `hostTriple()` 为空时报错，避免生成无法被 Tauri 识别的文件名。
- 复制后再次校验目标文件存在。

## 运行时

- `ask_bin_path` / `browser_bin_path` / `kb_bin_path` / `office_bin_path` 已优先查 `current_exe().parent()`，无需修改。
- macOS/Linux 的 externalBin 也在主程序同目录，兼容。

## 风险

- 安装包体积增加（四个 Rust 小二进制，约 1–2 MB）。
- 交叉编译需使用正确 triple；脚本已优先 `LIGHTR_TARGET_TRIPLE`。
- 如果 Tauri externalBin 对文件名有额外要求，以 Tauri 文档为准；本方案使用标准的 `<name>-<triple>` 形式。
