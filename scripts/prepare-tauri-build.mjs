#!/usr/bin/env node
/**
 * Tauri `beforeBuildCommand` 的跨平台实现（Windows / macOS / Linux 通用）。
 *
 * 依次完成：
 *   1. `ensure-goose-acp.mjs`：把内置 Agent 的 goose-acp 放进 externalBin 目录。
 *   2. `browser-agent/build.mjs --check`：校验隔离世界脚本包未漂移
 *      （vendored Playwright 哈希 + bundle 与提交版本逐字节一致）。
 *   3. `pnpm build`：生成前端产物（Tauri `frontendDist` 指向 ../dist）。
 *   4. `cargo build --release --bin lightr-ask-mcp ...`：编译四个伴生 MCP
 *      进程（ask / browser / kb / office）；CI 交叉编译时由
 *      LIGHTR_TARGET_TRIPLE 指定目标三元组。
 *   5. Windows 本地构建时依次运行 ask 与 browser 的 smoke 测试，确认伴生
 *      进程可正常响应；任一失败即退出。
 *
 * 伴生进程是同一个 Cargo 包里的另外四个 `[[bin]]`。Tauri 只会打包
 * `bundle.externalBin` 显式列出的文件，因此这里必须把编译产物复制到
 * `src-tauri/binaries/<name>-<target-triple>[.exe]`，再由 tauri.conf.json
 * 的 externalBin 打进安装包（Windows 安装目录 / macOS Contents/MacOS /
 * Linux usr/bin）。运行时由 `*_bin_path` 优先在主程序同目录查找。
 */

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tauriDir = path.join(projectRoot, 'src-tauri');

function run(command, args, { cwd = projectRoot, env = process.env } = {}) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', env });
  if (result.error) {
    console.error(`[prepare] 无法启动 ${command}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

/** 用平台 shell 执行一行命令（Windows 的 pnpm 是 .cmd，需要 cmd.exe 承载）。 */
function runLine(line, cwd = projectRoot) {
  if (process.platform === 'win32') {
    run('cmd.exe', ['/d', '/s', '/c', line], { cwd });
    return;
  }
  run('sh', ['-c', line], { cwd });
}

// 内置 Agent（Lightr Agent）：Tauri 打包前必须把 goose-acp 放到
// src-tauri/binaries/goose-acp-<triple>[.exe]，否则 externalBin 校验失败。
// 已存在且 sha256 命中时该脚本幂等跳过。
run('node', [path.join(projectRoot, 'scripts', 'ensure-goose-acp.mjs')]);

// 隔离世界脚本包是提交到仓库的构建产物（src-tauri/src/browser/js/agent.bundle.js）。
// 先校验 vendored Playwright 哈希与 bundle 字节一致，避免把过期脚本打进包。
run('node', [path.join(projectRoot, 'browser-agent', 'build.mjs'), '--check']);

runLine('pnpm build');

// CI 交叉编译（如 macOS 构建另一个架构）必须把两个伴生进程编到同一目标架构。
// 优先用 workflow 显式传入的 LIGHTR_TARGET_TRIPLE；Tauri 也会设置
// TAURI_ENV_TARGET_TRIPLE，但原生构建时它等于宿主三元组，此时必须保持
// cargo 默认的 target/release 目录（否则 Windows smoke 测试找不到产物）。
function hostTriple() {
  const result = spawnSync('rustc', ['-vV'], { encoding: 'utf8' });
  if (result.status !== 0 || !result.stdout) return '';
  const match = result.stdout.match(/^host:\s*(.+)$/m);
  return match ? match[1].trim() : '';
}

let triple = (process.env.LIGHTR_TARGET_TRIPLE || '').trim();
if (!triple) {
  const tauriTriple = (process.env.TAURI_ENV_TARGET_TRIPLE || '').trim();
  if (tauriTriple && tauriTriple !== hostTriple()) {
    triple = tauriTriple;
  }
}
const isWindows = triple ? triple.includes('windows') : process.platform === 'win32';
const exeSuffix = isWindows ? '.exe' : '';

const cargoArgs = [
  'build',
  '--release',
  '--bin',
  'lightr-ask-mcp',
  '--bin',
  'lightr-browser-mcp',
  '--bin',
  'lightr-kb-mcp',
  '--bin',
  'lightr-office-mcp',
];
if (triple) {
  cargoArgs.push('--target', triple);
}
// 编译伴生进程时，主 crate 的 tauri-build 也会校验 externalBin。
// 此时四个伴生文件尚未复制到 binaries/，用临时配置只保留 goose-acp，
// 避免「文件还没生成就要求文件存在」的鸡生蛋失败。
const companionBuildConfig = JSON.stringify({
  bundle: { externalBin: ['binaries/goose-acp'] },
});
run('cargo', cargoArgs, {
  cwd: tauriDir,
  env: { ...process.env, TAURI_CONFIG: companionBuildConfig },
});

const releaseDir = path.join(tauriDir, 'target', ...(triple ? [triple] : []), 'release');
const companionBins = ['lightr-ask-mcp', 'lightr-browser-mcp', 'lightr-kb-mcp', 'lightr-office-mcp'];
const targetTriple = triple || hostTriple();
if (!targetTriple) {
  console.error('[prepare] 无法确定目标三元组，无法生成 externalBin 文件名');
  process.exit(1);
}
const binariesDir = path.join(tauriDir, 'binaries');
mkdirSync(binariesDir, { recursive: true });
for (const name of companionBins) {
  const builtBinary = path.join(releaseDir, `${name}${exeSuffix}`);
  if (!existsSync(builtBinary)) {
    console.error(`[prepare] 未找到伴生 MCP 构建产物: ${builtBinary}`);
    process.exit(1);
  }
  const destination = path.join(binariesDir, `${name}-${targetTriple}${exeSuffix}`);
  copyFileSync(builtBinary, destination);
  if (!existsSync(destination)) {
    console.error(`[prepare] 伴生 MCP 复制失败: ${destination}`);
    process.exit(1);
  }
  console.log(
    `[prepare] 伴生 MCP 产物: ${path.relative(projectRoot, builtBinary)} -> ${path.relative(projectRoot, destination)}`,
  );
}

if (process.platform === 'win32' && !triple) {
  const smokes = ['smoke-lightr-ask-mcp.ps1', 'smoke-lightr-browser-mcp.ps1'];
  for (const smoke of smokes) {
    run('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(projectRoot, 'scripts', smoke),
      '-Configuration',
      'release',
    ]);
  }
}
