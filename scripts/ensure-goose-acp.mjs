#!/usr/bin/env node
/**
 * 拉取并校验内置 Agent 的 lean ACP 二进制（goose-acp）。
 *
 * 为什么需要：goose-acp 是上游预编译产物，不是本 crate 的 [[bin]]，无法被
 * Tauri 自动打包；必须按 `externalBin` 约定放到 `src-tauri/binaries/goose-acp-<triple>`。
 *
 * 约定：
 *   - 固定版本 + 固定 sha256，构建期校验，运行时零联网。
 *   - 已存在且标记文件哈希一致 → 跳过（幂等）。
 *   - 解包优先 `tar -xf`（Windows 10+ / macOS / Linux 均自带 bsdtar，zip 与 tar.gz 通吃）。
 */

import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const binariesDir = path.join(projectRoot, 'src-tauri', 'binaries');

const GOOSE_VERSION = 'v1.60.2';
const RELEASE_BASE = `https://github.com/aaif-goose/goose/releases/download/${GOOSE_VERSION}`;

/** 目标三元组 → 发布产物 + sha256（来源：Release API assets[].digest）。 */
const ASSETS = {
  'x86_64-pc-windows-msvc': {
    archive: 'goose-acp-x86_64-pc-windows-msvc.zip',
    sha256: '536c65404f4a4c0d27cb3dd085d6389e1d2038bb9c2a4c8ee850f62da00c2f95',
    exe: '.exe',
  },
  'aarch64-apple-darwin': {
    archive: 'goose-acp-aarch64-apple-darwin.tar.gz',
    sha256: 'dc4e24dd5e5b32e806da498d47c35f4fc47932ae5140dc897e8a2bc397e3c234',
    exe: '',
  },
  'x86_64-apple-darwin': {
    archive: 'goose-acp-x86_64-apple-darwin.tar.gz',
    sha256: '5bdc762a526e92d64d0e9dadd8651ac797158ae182d0cae3ed2054e68113840b',
    exe: '',
  },
  'x86_64-unknown-linux-gnu': {
    archive: 'goose-acp-x86_64-unknown-linux-gnu.tar.gz',
    sha256: '75cc280071d08c2963ab2e9fd3a6adaa8dd3a7a318f1ba5acffbb06cb0c6a261',
    exe: '',
  },
  'aarch64-unknown-linux-gnu': {
    archive: 'goose-acp-aarch64-unknown-linux-gnu.tar.gz',
    sha256: 'fb219b5c3d073ad86e8d86c041c4c33e55e94f89576029faa6b10188ccb997c3',
    exe: '',
  },
};

function hostTriple() {
  const result = spawnSync('rustc', ['-vV'], { encoding: 'utf8' });
  if (result.status !== 0 || !result.stdout) return '';
  const match = result.stdout.match(/^host:\s*(.+)$/m);
  return match ? match[1].trim() : '';
}

function resolveTriple() {
  const explicit = (process.env.LIGHTR_TARGET_TRIPLE || '').trim();
  if (explicit) return explicit;
  const tauri = (process.env.TAURI_ENV_TARGET_TRIPLE || '').trim();
  if (tauri) return tauri;
  return hostTriple();
}

function sha256File(file) {
  const hash = createHash('sha256');
  hash.update(readFileSync(file));
  return hash.digest('hex');
}

/** 用全局 fetch 下载（自动跟随 GitHub → release-assets 的 302）。 */
async function download(url, dest) {
  const response = await fetch(url, { headers: { 'User-Agent': 'lightr-vibe-build' } });
  if (!response.ok || !response.body) {
    throw new Error(`下载失败 HTTP ${response.status}: ${url}`);
  }
  const total = Number(response.headers.get('content-length') ?? 0);
  if (total > 0) console.log(`[goose-acp] 大小 ${(total / 1024 / 1024).toFixed(1)} MB`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(dest));
}

/** 在解包目录里递归找 goose-acp 可执行文件（发布包可能带一层目录）。 */
function findBinary(dir, exeSuffix) {
  const target = `goose-acp${exeSuffix}`;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = findBinary(full, exeSuffix);
      if (nested) return nested;
    } else if (entry.name === target) {
      return full;
    }
  }
  return '';
}

async function ensure() {
  const triple = resolveTriple();
  const asset = ASSETS[triple];
  if (!asset) {
    console.error(`[goose-acp] 不支持的目标三元组: ${triple || '<unknown>'}`);
    console.error(`[goose-acp] 可选: ${Object.keys(ASSETS).join(', ')}`);
    process.exit(1);
  }

  mkdirSync(binariesDir, { recursive: true });
  const binPath = path.join(binariesDir, `goose-acp-${triple}${asset.exe}`);
  const markerPath = `${binPath}.sha256`;

  if (existsSync(binPath) && existsSync(markerPath)) {
    const marker = readFileSync(markerPath, 'utf8').trim();
    if (marker === asset.sha256) {
      console.log(`[goose-acp] 已就绪: ${path.relative(projectRoot, binPath)}`);
      return;
    }
  }

  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'goose-acp-'));
  const archivePath = path.join(tempDir, asset.archive);
  const url = `${RELEASE_BASE}/${asset.archive}`;
  try {
    console.log(`[goose-acp] 下载 ${GOOSE_VERSION} ${triple}`);
    await download(url, archivePath);

    const actual = sha256File(archivePath);
    if (actual !== asset.sha256) {
      throw new Error(`sha256 不匹配\n  期望: ${asset.sha256}\n  实际: ${actual}\n  URL: ${url}`);
    }

    const extractDir = path.join(tempDir, 'extract');
    mkdirSync(extractDir, { recursive: true });
    execFileSync('tar', ['-xf', archivePath, '-C', extractDir], { stdio: 'inherit' });

    const found = findBinary(extractDir, asset.exe);
    if (!found) throw new Error(`解包后未找到 goose-acp${asset.exe}: ${archivePath}`);
    if (statSync(found).size === 0) throw new Error(`解包产物为空: ${found}`);

    copyFileSync(found, binPath);
    writeFileSync(markerPath, `${asset.sha256}\n`);
    console.log(`[goose-acp] 完成: ${path.relative(projectRoot, binPath)}`);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

ensure().catch((error) => {
  console.error(`[goose-acp] ${error.message}`);
  process.exit(1);
});
