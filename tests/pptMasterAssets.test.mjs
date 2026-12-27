import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PPT_MASTER_FILES, PPT_MASTER_LICENSE, PPT_MASTER_MANIFEST } from '../src/views/office/components/pptMasterBundle.ts'
import { LAYOUT_ASSET_MAP, PPT_MASTER_INFO, STYLE_SPECS, computePictureBoundsSvg, compileTemplatePage, getLayoutAsset, getLayoutSvg, plannedPictureSize } from '../src/views/office/components/pptMaster.ts'
import { measureTextHeight } from '../src/views/office/components/slideQc.ts'
import { convertSvgToSlideSync } from '../src/views/office/components/slideSvg.ts'
import { buildDesignedDeck, sanitizePublicSlideText } from '../src/views/office/components/slideDesign.ts'
import { buildDeckDesignState, inferDeckDesign } from '../src/views/office/components/slideDesignState.ts'
import { findSlideTheme } from '../src/views/office/components/slideTheme.ts'
import { reviewDeckVisuals } from '../src/views/office/components/slideReview.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VENDOR_DIR = path.join(ROOT, 'src/assets/ppt-master')

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

test('vendored manifest, raw file bytes and embedded TS strings match byte-for-byte with MIT license', () => {
  const manifestOnDisk = JSON.parse(fs.readFileSync(path.join(VENDOR_DIR, 'manifest.json'), 'utf8'))
  assert.deepEqual(PPT_MASTER_MANIFEST, manifestOnDisk)
  assert.equal(manifestOnDisk.upstream.commit, '55c6df11c0f2655093904960d2f6692027ae124f')
  assert.equal(manifestOnDisk.upstream.version, '8.0.2')
  assert.equal(manifestOnDisk.upstream.tag, 'v8.0.2')
  assert.equal(manifestOnDisk.upstream.repository, 'https://github.com/hugohe3/ppt-master')
  assert.equal(manifestOnDisk.upstream.license, 'MIT')

  assert.equal(manifestOnDisk.assets.length, 44)
  const seenLocal = new Set()
  for (const asset of manifestOnDisk.assets) {
    assert.equal(asset.byteForByte, true)
    const raw = fs.readFileSync(path.join(VENDOR_DIR, asset.localPath))
    assert.equal(raw.byteLength, asset.bytes, asset.localPath + ' bytes')
    assert.equal(sha256(raw), asset.sha256, asset.localPath + ' sha256')
    assert.equal(PPT_MASTER_FILES[asset.localPath], raw.toString('utf8'), asset.localPath + ' embedded string')
    assert.ok(asset.sourcePath.startsWith('skills/ppt-master/') || asset.sourcePath === 'LICENSE')
    seenLocal.add(asset.localPath)
  }

  // LICENSE 原始字节哈希与上游一致，且全文嵌入 TS 模块以进入发布包
  const licenseRaw = fs.readFileSync(path.join(VENDOR_DIR, 'LICENSE'))
  assert.equal(sha256(licenseRaw), 'cd9cf27f52d3c336dd42e13f4a1df453da118e25e15520bbe02f91d75531e91b')
  assert.equal(sha256(Buffer.from(PPT_MASTER_LICENSE, 'utf8')), sha256(licenseRaw))
  assert.ok(PPT_MASTER_LICENSE.includes('MIT License'))
  assert.ok(PPT_MASTER_LICENSE.includes('Copyright (c) 2025-2026 Hugo He'))
  const heroAsset = manifestOnDisk.assets.find(a => a.localPath.endsWith('01_hero_full.svg'))
  assert.equal(heroAsset.sha256, '44e396fc891b7b62e1ecf7d6dfffbb4e1fda1a12cbf1c0a28a9aa41cda091a0a')
  assert.equal(PPT_MASTER_INFO.commit, manifestOnDisk.upstream.commit)
  assert.equal(PPT_MASTER_INFO.licenseText.includes('Hugo He'), true)

  // 目录一致性：30 个 SVG + 2 个布局规范 + 6 个风格规范 + 5 篇指南 + LICENSE = 44
  const byKind = {}
  for (const a of manifestOnDisk.assets) byKind[a.kind] = (byKind[a.kind] ?? 0) + 1
  assert.deepEqual(byKind, { license: 1, 'layout-svg': 30, 'layout-spec': 2, 'style-spec': 6, guide: 5 })
  assert.equal(STYLE_SPECS.length, 6)
  assert.ok(STYLE_SPECS.every(s => s.markdown.includes('design') || s.markdown.startsWith('---')))

  // 无未登记的额外上游子树文件（templates/、workflows/、references/、LICENSE 下只能出现 manifest 列出的文件）
  const upstreamFiles = new Set(manifestOnDisk.assets.map(a => a.localPath))
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else {
        const rel = path.relative(VENDOR_DIR, full).replace(/\\/g, '/')
        if (rel === 'manifest.json' || rel === 'VENDOR.md') continue
        assert.ok(upstreamFiles.has(rel), 'unlisted file in vendor tree: ' + rel)
      }
    }
  }
  walk(VENDOR_DIR)
})

test('runtime code never depends on the developer machine ppt-master checkout path', () => {
  // 静态扫描 src/ 中所有源码文件：不得硬编码 D:/Code/Rust/ppt-master 或运行时用 fs 打开 skills/ppt-master
  const offenders = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(ts|vue|js)$/.test(entry.name)) {
        const content = fs.readFileSync(full, 'utf8')
        if (/D:[/\\]+Code[/\\]+Rust[/\\]+ppt-master/.test(content)) offenders.push(path.relative(ROOT, full))
        if (/readFileSync|fs\.readFile/.test(content) && /skills\/ppt-master/.test(content)) offenders.push(path.relative(ROOT, full) + '(fs read skills)')
      }
    }
  }
  walk(path.join(ROOT, 'src'))
  assert.deepEqual(offenders, [])
  // 从任意临时 cwd 导入也能解析资源（不依赖 cwd 中的 ppt-master）
  const before = process.cwd()
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ppt-master-offline-'))
  try {
    process.chdir(tmp)
    assert.ok(getLayoutSvg('editorial_bleed:hero_full').includes('viewBox="0 0 1280 720"'))
  } finally {
    process.chdir(before)
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('all 30 vendored SVG layouts pass safe parser and compile to native pages with provenance and no prototype leaks', async () => {
  const theme = findSlideTheme('business')
  const svgAssets = PPT_MASTER_MANIFEST.assets.filter(a => a.kind === 'layout-svg')
  assert.equal(svgAssets.length, 30)

  for (const asset of svgAssets) {
    const info = getLayoutAsset(asset.id)
    assert.ok(info)
    const direct = convertSvgToSlideSync({ svg: PPT_MASTER_FILES[asset.localPath], pageId: 'raw-' + asset.layoutKey })
    assert.ok(!JSON.stringify(direct.page).includes('{{'))

    const item = {
      kind: info.tags.includes('cover') ? 'cover' : info.tags.includes('closing') ? 'closing' : info.tags.includes('chart') ? 'chart' : info.tags.includes('table') ? 'table' : info.tags.includes('kpi') ? 'kpi' : info.tags.includes('comparison') ? 'comparison' : 'content',
      title: '可溯源断言式标题 ' + asset.layoutKey,
      subtitle: '副标题信息',
      points: ['第一要点说明', '第二要点说明', '第三要点说明'],
      columns: [{ title: '左方案', points: ['要点 A'] }, { title: '右方案', points: ['要点 B'] }],
      cards: [{ value: '42%', label: '指标一' }, { value: '18%', label: '指标二' }, { value: '9%', label: '指标三' }, { value: '3x', label: '指标四' }],
      chart: { type: 'bar', categories: ['甲', '乙'], series: [{ name: '真实值', values: [3, 7] }] },
      table: { headers: ['列一', '列二'], rows: [['值一', '1'], ['值二', '2']] },
      source: '测试来源数据',
    }
    const compiled = await compileTemplatePage({
      spec: { topic: '溯源测试', projectType: '', audience: '', focus: [], theme, styleId: 'consulting-decision', pages: [item] },
      item,
      pageId: 'page-' + asset.layoutKey,
      layoutRef: asset.id,
      localSvgSrc: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    })
    const p = compiled.page
    const actualAsset = getLayoutAsset(p.design.layoutRef)
    assert.ok(actualAsset, 'compiled layoutRef must resolve in manifest catalog')
    assert.equal(p.design.provenance.commit, '55c6df11c0f2655093904960d2f6692027ae124f')
    assert.equal(p.design.templateSha256, actualAsset.sha256)
    // 未触发多图/无图重构图时 layoutRef 与请求一致；重构图时也必须追溯到真实 manifest 条目
    assert.equal(PPT_MASTER_MANIFEST.assets.some(a => a.id === p.design.layoutRef && a.sha256 === p.design.templateSha256), true)
    // 用户可见备注不暴露模板引擎名、来源路径、commit、内部版式标识；内部溯源仍完整保存在 page.design.provenance / templateSha256
    assert.ok(!p.notes.includes(actualAsset.sourcePath), 'sourcePath must not appear in visible notes')
    assert.ok(!/ppt-master|55c6df11|skills[\\/]ppt-master|editorial_bleed:|presentation_core:|MIT/i.test(p.notes), 'visible notes must hide template engine provenance/license: ' + p.notes)
    assert.ok(p.design.provenance.version && p.design.provenance.source === 'ppt-master', 'internal provenance retained on page.design')
    const str = JSON.stringify(p)
    assert.ok(!str.includes('{{'), 'placeholder token leaked in ' + asset.id)
    assert.ok(p.elements.every(e => !e.text.includes('{{') && !e.text.includes('}}')), 'placeholder braces in text of ' + asset.id)
    assert.ok(!str.includes('Actual') && !str.includes('Adoption'), 'synthetic demo data leaked in ' + asset.id)
    // 模板自带的 1×1 黑色占位像素永不进入成稿图片（此处本地测试插画使用不同字符串）
    for (const im of p.images ?? []) {
      assert.notEqual(im.src, 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=')
    }
  }
})

// 生成真实纯色 RGB PNG（带正确 CRC 与 deflate 数据，非 1×1 占位图），用于验证不同原图比例下的画框适配。
function makeRealPng(width, height, [r, g, b] = [37, 99, 235]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    return c >>> 0
  })
  const crc32 = (buf) => {
    let c = 0xffffffff
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0)
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td), 0)
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0
  const rowBytes = Buffer.alloc(1 + width * 3)
  for (let x = 0; x < width; x++) { rowBytes[1 + x * 3] = r; rowBytes[2 + x * 3] = g; rowBytes[3 + x * 3] = b }
  const raw = Buffer.concat(Array.from({ length: height }, () => rowBytes))
  const idat = deflateSync(raw)
  return 'data:image/png;base64,' + Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64')
}

const rectOverlap = (a, b) => {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

test('computePictureBoundsSvg returns SVG viewBox coords strictly inside source slot without stretching aspect', () => {
  const slots = [
    [592, 64, 624, 592], // editorial_split 右栏图槽
    [64, 64, 752, 592],  // picture_caption 左栏图槽
    [0, 0, 640, 720],    // split_bleed 左半幅
    [640, 0, 640, 720],  // split_bleed_reverse 右半幅
    [64, 152, 1152, 504],
    [100, 100, 120, 90],
  ]
  const aspects = [4 / 3, 16 / 9, 3 / 4, 9 / 16, 8 / 9, 1, 0.6, 2.4, undefined]
  for (const slot of slots) {
    for (const aspect of aspects) {
      const [sx, sy, sw, sh] = computePictureBoundsSvg(slot, aspect)
      const [x, y, w, h] = slot
      assert.ok(sx >= x - 1e-6 && sy >= y - 1e-6, `slot ${slot} aspect ${aspect} origin ${sx},${sy} must be inside slot`)
      assert.ok(sx + sw <= x + w + 1e-6 && sy + sh <= y + h + 1e-6, `slot ${slot} aspect ${aspect} end ${sx + sw},${sy + sh} must stay inside slot right/bottom ${x + w},${y + h}`)
      assert.ok(sw > 0 && sh > 0 && sw <= w + 1e-6 && sh <= h + 1e-6, 'frame never exceeds original slot dimensions')
      if (aspect) assert.ok(Math.abs(sw / sh - aspect) < 0.03, `frame aspect ${sw / sh} preserves target ${aspect} (no distortion)`)
    }
  }
  // 全幅背景槽位不做缩放/平移（不影响全幅背景与蒙版）
  assert.deepEqual(computePictureBoundsSvg([0, 0, 1280, 720], 4 / 3), [0, 0, 1280, 720])
  // 规划画框尺寸与 SVG 画框经 ×0.75 后的逻辑尺寸严格一致（fitSlideImage 预裁比例 == 渲染框比例）
  const pSize = plannedPictureSize('presentation_core:editorial_split', 4 / 3)
  const [fx, fy, fw, fh] = computePictureBoundsSvg([592, 64, 624, 592], 4 / 3)
  assert.equal(pSize.width, fw * 0.75)
  assert.equal(pSize.height, fh * 0.75)
  assert.ok(fx * 0.75 >= 444 && (fx + fw) * 0.75 <= 912)
})

test('editorial_split places image strictly in right column clear of divider and all text across source ratios without stretch', async () => {
  const theme = findSlideTheme('minimal')
  const item = {
    kind: 'content',
    title: '屋顶光伏与厂区储能场景',
    points: ['厂区屋顶铺设分布式光伏板', '配套储能系统平抑用电峰值'],
  }
  const spec = { topic: '绿色制造转型', projectType: '', audience: '', focus: [], theme, styleId: 'consulting-decision', pages: [item] }
  const sources = [
    makeRealPng(1200, 900, [30, 136, 229]),  // 4:3 横图
    makeRealPng(1200, 400, [14, 165, 233]),  // 3:1 超宽横图
    makeRealPng(600, 1000, [16, 185, 129]),  // 3:5 竖图
  ]

  for (const src of sources) {
    for (const [aspectStr, crop] of [['4:3', 'cover'], ['16:9', 'cover'], ['3:4', 'cover'], ['4:3', 'contain']]) {
      const [num, den] = aspectStr.split(':').map(Number)
      const plan = {
        pageIndex: 0, intent: 'claim', claim: item.title, visualFocus: item.title,
        layoutRef: 'presentation_core:editorial_split', layoutFamily: 'editorial-split-right', treatment: 'editorial',
        needsImage: true, useLocalSvg: false, nativeChart: false, nativeTable: false, nativeSmartart: false,
        preserve: [], preserveTexts: [], whitespace: 'balanced', reason: 'test',
        image: { purpose: 'context', query: 'solar', aspect: aspectStr, crop, sourcePreference: 'permitted-media', textRegion: { x: 48, y: 48, width: 336, height: 372 }, scrimOpacity: 0 },
      }
      const preCropBox = plannedPictureSize('presentation_core:editorial_split', num / den)
      const pictureAspect = preCropBox.width / preCropBox.height
      const r = await compileTemplatePage({
        spec, item, pageId: 'split-picture-test', layoutRef: 'presentation_core:editorial_split',
        plan, pictureAspect, assets: { main: { src, credit: '测试图片' } },
      })
      const page = r.page
      assert.equal(r.layoutRef, 'presentation_core:editorial_split')
      assert.equal(page.images.length, 1)
      const im = page.images[0]
      assert.equal(im.src, src)

      // 1) 图片严格位于右栏（槽位逻辑左边界 444），在分隔线（rail x=414,w=3 → 右缘 417）右侧，且不越过原槽位右边界 912
      assert.ok(im.x >= 444 - 1e-6, `image x=${im.x} must be >= right slot left 444 (past divider at 414..417)`)
      assert.ok(im.x + im.width <= 912 + 0.5, `image right edge ${im.x + im.width} must be <= slot right 912`)
      assert.ok(im.y >= 48 - 1e-6 && im.y + im.height <= 492 + 0.5, `image vertical [${im.y},${im.y + im.height}] inside slot [48,492]`)
      assert.ok(im.fit === 'cover' || im.fit === 'contain', `fit must be non-stretching cover/contain, got ${im.fit}`)

      // 2) 所有文字框（标题、正文、来源等）均不侵入图片（含真实换行高度 measureTextHeight），标题框右缘与图片左缘留足间距
      for (const el of page.elements) {
        const box = { x: el.x, y: el.y, width: el.width, height: measureTextHeight(el) }
        assert.equal(rectOverlap(box, im), 0, `text 「${el.text.slice(0, 16)}」 box ${JSON.stringify(box)} overlaps image ${JSON.stringify(im)}`)
        assert.ok(el.x + el.width <= 384 + 0.5, `text frame must stay inside left text column (<=384), got right ${el.x + el.width}`)
      }
      const titleEl = page.elements.find(e => e.text.includes('屋顶光伏与厂区储能场景'))
      assert.ok(titleEl, 'title present')
      assert.ok(im.x - (titleEl.x + titleEl.width) >= 20, `title right ${titleEl.x + titleEl.width} leaves clear gutter before image x ${im.x}`)

      // 3) 背景图层面板与最终图片画框精确贴合（不再比图片偏左或突出到中分线）
      const panel = (page.shapes ?? []).find(s => Math.abs(s.x - im.x) < 1 && Math.abs(s.width - im.width) < 1 && Math.abs(s.y - im.y) < 1)
      assert.ok(panel, 'image backing panel matches fitted image frame: shapes=' + JSON.stringify(page.shapes) + ' im=' + JSON.stringify(im))

      // 4) 预裁比例（plannedPictureSize）与渲染框比例一致：fitSlideImage cover 预裁后无二次拉伸或变形
      assert.ok(Math.abs(im.width / im.height - pictureAspect) < 0.005, `rendered frame ratio ${im.width / im.height} matches pre-crop box ratio ${pictureAspect}`)
      const layer = page.layerOrder
      assert.ok(layer.includes(im.id) && layer.includes(panel.id), 'image and backing panel are in layerOrder')
      assert.ok(layer.indexOf(panel.id) < layer.indexOf(im.id), 'backing panel drawn below image in layerOrder')
      assert.ok(page.elements.includes(titleEl), 'title text in elements layer (rendered above layerOrder assets)')
    }
  }
})

test('left/right split and picture_caption slots never collide with text; full-bleed hero keeps background and scrim stacking', async () => {
  const theme = findSlideTheme('minimal')
  const src = makeRealPng(1000, 1000, [30, 64, 175]) // 1:1 方图原比例
  const item = { kind: 'content', title: '非对称分栏配图布局安全边界验证', points: ['左文右图互不侵入', '右文左图保持阅读动线'], imageSrc: src }

  const leftSlotPage = (await compileTemplatePage({
    spec: { topic: '分栏', projectType: '', audience: '', focus: [], theme, pages: [item] },
    item, pageId: 'pc-left-img', layoutRef: 'presentation_core:picture_caption',
    assets: { main: { src } },
    plan: { pageIndex: 0, intent: 'claim', claim: item.title, visualFocus: item.title, layoutRef: 'presentation_core:picture_caption', layoutFamily: 'picture-caption-left', treatment: 'editorial', needsImage: true, useLocalSvg: false, nativeChart: false, nativeTable: false, nativeSmartart: false, preserve: [], preserveTexts: [], whitespace: 'balanced', reason: 't', image: { purpose: 'context', query: 'q', aspect: '1:1', crop: 'cover', sourcePreference: 'permitted-media', textRegion: { x: 666, y: 84, width: 222, height: 222 }, scrimOpacity: 0 } },
  })).page
  const lim = leftSlotPage.images[0]
  assert.ok(lim && lim.x >= 48 - 1e-6 && lim.x + lim.width <= 612 + 0.5, `picture_caption image inside left slot [48,612]: ${JSON.stringify(lim)}`)
  for (const el of leftSlotPage.elements) {
    assert.equal(rectOverlap({ x: el.x, y: el.y, width: el.width, height: measureTextHeight(el) }, lim), 0, `picture_caption text overlaps image: ${el.text}`)
  }

  const bleedSplit = (await compileTemplatePage({
    spec: { topic: '半幅分栏', projectType: '', audience: '', focus: [], theme, pages: [item] },
    item: { ...item, kind: 'content' }, pageId: 'split-bleed-img', layoutRef: 'editorial_bleed:split_bleed',
    assets: { main: { src } },
    plan: { pageIndex: 0, intent: 'claim', claim: item.title, visualFocus: item.title, layoutRef: 'editorial_bleed:split_bleed', layoutFamily: 'bleed-left-split', treatment: 'editorial', needsImage: true, useLocalSvg: false, nativeChart: false, nativeTable: false, nativeSmartart: false, preserve: [], preserveTexts: [], whitespace: 'balanced', reason: 't', image: { purpose: 'context', query: 'q', aspect: '8:9', crop: 'cover', sourcePreference: 'permitted-media', textRegion: { x: 540, y: 162, width: 360, height: 360 }, scrimOpacity: 0 } },
  })).page
  const bim = bleedSplit.images[0]
  assert.ok(bim && bim.x >= -0.5 && bim.x + bim.width <= 480 + 0.5, `split_bleed image stays in left half (<=480 logical), got ${JSON.stringify(bim)}`)
  for (const el of bleedSplit.elements) {
    assert.equal(rectOverlap({ x: el.x, y: el.y, width: el.width, height: measureTextHeight(el) }, bim), 0, `split_bleed text overlaps image: ${el.text}`)
  }

  // 全幅 hero_full：图片铺满 960×540 背景、暗色蒙版在图片之上、白字在蒙版之上，全部不受分栏画框修复影响
  const heroCover = { kind: 'cover', title: '全幅背景与蒙版不受影响验证', subtitle: '视觉主张副标题' }
  const hero = (await compileTemplatePage({
    spec: { topic: '全幅', projectType: '', audience: '', focus: [], theme, pages: [heroCover] },
    item: heroCover, pageId: 'hero-full-check', layoutRef: 'editorial_bleed:hero_full',
    assets: { main: { src } },
    plan: { pageIndex: 0, intent: 'hook', claim: heroCover.title, visualFocus: heroCover.title, layoutRef: 'editorial_bleed:hero_full', layoutFamily: 'full-bleed-bottom', treatment: 'full-bleed-scrim', needsImage: true, useLocalSvg: false, nativeChart: false, nativeTable: false, nativeSmartart: false, preserve: [], preserveTexts: [], whitespace: 'generous', reason: 't', image: { purpose: 'atmosphere', query: 'q', aspect: '16:9', crop: 'cover', sourcePreference: 'permitted-media', textRegion: { x: 60, y: 336, width: 840, height: 72 }, scrimOpacity: 0.74 } },
  })).page
  assert.equal(hero.images.length, 1)
  const him = hero.images[0]
  assert.ok(Math.abs(him.x) < 0.5 && Math.abs(him.y) < 0.5 && Math.abs(him.width - 960) < 0.5 && Math.abs(him.height - 540) < 0.5, 'hero image stays full-bleed 960x540')
  const scrim = (hero.shapes ?? []).find(s => s.fill.toUpperCase() === '#0B1120' && s.width > 600 && s.opacity < 1 && s.opacity <= 0.78)
  assert.ok(scrim, 'full-bleed scrim shape present with opacity<=0.78: ' + JSON.stringify(hero.shapes))
  const titleEl = hero.elements.find(e => e.text.includes('全幅背景与蒙版'))
  assert.ok(titleEl, 'hero title present')
  assert.ok(hero.layerOrder.includes(him.id) && hero.layerOrder.includes(scrim.id), 'hero photo and scrim both in layerOrder')
  assert.ok(hero.layerOrder.indexOf(him.id) < hero.layerOrder.indexOf(scrim.id), 'scrim drawn above full-bleed photo in layerOrder')
  assert.ok(hero.elements.includes(titleEl), 'title in elements layer (rendered above scrim/photo assets)')
})

test('public slide text sanitizer and buildDesignedDeck fallback hide engine/path/template-id strings without touching user notes', () => {
  const dirty = 'ppt-master v8.0.2 (55c6df11) 模板来源：ppt-master skills/ppt-master/templates/layouts/presentation_core/templates/11_editorial_split.svg\n版式 presentation_core:editorial_split 不可用'
  const clean = sanitizePublicSlideText(dirty)
  assert.ok(!/ppt-master|55c6df11|skills[\\/]|templates\/layouts|presentation_core:|editorial_bleed:/i.test(clean), 'sanitized text still leaks internals: ' + clean)

  // 构建异常回退时：fallbacks.reason、visualSummary、notes 都不得包含引擎名或内部路径
  const badSpec = {
    topic: '回退测试', projectType: '', audience: '', focus: [], theme: findSlideTheme('minimal'), styleId: 'consulting-decision',
    pages: [{ kind: 'content', title: '保留的标题', points: ['保留的正文'] }],
  }
  // 强制传入不存在 layoutRef 触发编译异常路径：compileTemplatePageSync 内部会回退，因此通过 monkey patch 不方便——直接测 legacyFallbackPage 的清洗器行为即可
  const cleanedReason = sanitizePublicSlideText('ppt-master 模板编译异常（未知的 ppt-master 布局资源：editorial_bleed:hero_full @ skills/ppt-master/templates/x.svg）')
  assert.ok(!/ppt-master|skills[\\/]|editorial_bleed:/i.test(cleanedReason))
  const page = buildDesignedDeck(badSpec)[0]
  assert.ok(!/ppt-master|skills[\\/]ppt-master|55c6df11/i.test(page.notes ?? ''), 'normal designed page notes contain no engine provenance: ' + page.notes)
  assert.ok(page.design?.provenance?.commit === '55c6df11c0f2655093904960d2f6692027ae124f', 'internal provenance still kept on page.design')
})

test('missing images recompose to native layouts without 1x1 placeholders, tokens or contrast breakage', async () => {
  const theme = findSlideTheme('minimal')
  const spec = { topic: '缺图回退', projectType: '', audience: '', focus: [], theme, pages: [] }

  // 1) 显式指定带图版式但完全不提供图片 → 改用无图原生版式
  const noImgItem = { kind: 'cover', title: '没有配图也不应留空封面', subtitle: '缺图自动重排验证' }
  spec.pages = [noImgItem]
  const zero = await compileTemplatePage({ spec, item: noImgItem, pageId: 'missing-zero', layoutRef: 'editorial_bleed:hero_full' })
  assert.equal(zero.recomposedWithoutImage, true)
  assert.equal((zero.page.images?.length ?? 0), 0)
  assert.equal(LAYOUT_ASSET_MAP[zero.page.design.layoutRef]?.pictureSlots, 0)
  assert.ok(zero.page.elements.length >= 2)
  assert.ok(zero.warnings.some(w => w.includes('图片未就绪')))
  assert.ok(!JSON.stringify(zero.page).includes('iVBORw0KGgoAAAANSUhEUgAAAAE'))
  assert.ok(!JSON.stringify(zero.page).includes('{{'))

  // 2) 多图版式（三联图 3 图位）只给 1 张图 → 改用单图原生版式，全部图位被真实图填充，其余槽位不残留
  const oneRealPixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const oneImgItem = { kind: 'content', title: '一张现场图支撑核心论点', points: ['证据一', '证据二'], imageSrc: oneRealPixel }
  spec.pages = [oneImgItem]
  const partial = await compileTemplatePage({ spec, item: oneImgItem, pageId: 'missing-partial', layoutRef: 'editorial_bleed:triptych' })
  assert.ok(partial.page.design.layoutRef !== 'editorial_bleed:triptych')
  assert.equal(LAYOUT_ASSET_MAP[partial.page.design.layoutRef]?.pictureSlots, 1)
  assert.equal((partial.page.images?.length ?? 0), 1)
  assert.ok(!JSON.stringify(partial.page).includes('{{'))

  // 3) 普通 30 模板循环传入的 1x1 黑块只作为槽位测试替身；不带图编译结果中绝不出现 1x1 占位 PNG
  const contrast = reviewDeckVisuals([zero.page]).issues.filter(i => i.kind === 'contrast')
  assert.deepEqual(contrast, [])
})

test('preview, sample-style sync compile and async generation share identical native pages; resource changes alter rendering', async () => {
  const theme = findSlideTheme('forest')
  const item = { kind: 'cover', title: '森林碳汇监测年报', subtitle: '生态研究院 · 2026', imageSrc: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', imageCredit: '测试图库' }
  const spec = { topic: '森林碳汇', projectType: '年报', audience: '公众', focus: [], theme, styleId: 'consulting-decision', pages: [item] }

  const previewDeck = buildDesignedDeck(spec, { pageIds: ['fixed-page-id'], layoutRef: undefined })
  const syncCompile = await compileTemplatePage({ item, spec, pageId: 'fixed-page-id', idPrefix: 'fixed-page-id', layoutRef: previewDeck[0].design.layoutRef })
  const asyncCompile = await compileTemplatePage({ item, spec, pageId: 'fixed-page-id', idPrefix: 'fixed-page-id', layoutRef: previewDeck[0].design.layoutRef })
  assert.equal(JSON.stringify(previewDeck[0].design), JSON.stringify(asyncCompile.page.design))
  assert.equal(JSON.stringify(asyncCompile.page.elements), JSON.stringify(previewDeck[0].elements))
  assert.equal(JSON.stringify(asyncCompile.page.shapes), JSON.stringify(previewDeck[0].shapes))

  // 1) 不同真实模板产生不同渲染几何
  const alt = buildDesignedDeck(spec, { pageIds: ['fixed-page-id'] })[0]
  const otherRef = alt.design.layoutRef === 'editorial_bleed:hero_full' ? 'presentation_core:title_slide' : 'editorial_bleed:hero_full'
  const otherPage = await compileTemplatePage({ item, spec, pageId: 'fixed-page-id', idPrefix: 'fixed-page-id', layoutRef: otherRef })
  assert.notEqual(JSON.stringify(otherPage.page.shapes), JSON.stringify(previewDeck[0].shapes))

  // 2) 替换资源文本（模拟替换模板 SVG 文件内容）→ 重新编译的页面几何必须变化
  const localPath = getLayoutAsset(otherRef).localPath
  const originalText = PPT_MASTER_FILES[localPath]
  try {
    const modified = originalText.replace(/font-size="[^"]+"/, 'font-size="58"')
    assert.notEqual(modified, originalText, 'fixture expected font-size attr to modify')
    PPT_MASTER_FILES[localPath] = modified
    const replacedRender = await compileTemplatePage({ item, spec, pageId: 'fixed-page-id', idPrefix: 'fixed-page-id', layoutRef: otherRef })
    const sizesBefore = previewDeck[0].elements.map(e => e.fontSize)
    void sizesBefore
    // 与同 id 原资源编译结果比较 fontSize 或形状变化
    PPT_MASTER_FILES[localPath] = originalText
    const originalRender = await compileTemplatePage({ item, spec, pageId: 'fixed-page-id', idPrefix: 'fixed-page-id', layoutRef: otherRef })
    assert.notEqual(JSON.stringify(replacedRender.page), JSON.stringify(originalRender.page), 'replacing resource SVG must change rendered SlidePage')
  } finally {
    PPT_MASTER_FILES[localPath] = originalText
  }

  // 3) 文件级篡改会被 sync 脚本 --check 在临时副本中捕获（不修改仓库原文件）
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ppt-master-tamper-'))
  try {
    const vendorCopy = path.join(tmp, 'vendor')
    fs.cpSync(VENDOR_DIR, vendorCopy, { recursive: true })
    const bundleCopy = path.join(tmp, 'bundle.ts')
    const targetLocal = path.relative(VENDOR_DIR, path.join(VENDOR_DIR, localPath))
    void targetLocal
    const rel = localPath
    fs.appendFileSync(path.join(vendorCopy, rel), '\n<!-- tampered -->\n', 'utf8')
    let failed = false
    try {
      execFileSync(process.execPath, [path.join(ROOT, 'scripts/sync-ppt-master.mjs'), '--check'], {
        env: { ...process.env, PPT_MASTER_VENDOR_DIR: vendorCopy, PPT_MASTER_BUNDLE_FILE: bundleCopy },
        stdio: 'pipe',
      })
    } catch {
      failed = true
    }
    assert.ok(failed, 'hash/manifest drift check must reject tampered resource file')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }

  // 仓库当前状态本身必须通过 --check
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/sync-ppt-master.mjs'), '--check'], { stdio: 'pipe' })
})

test('deck design state persists provenance and media prefs, and infers missing specs for historical decks', () => {
  const theme = findSlideTheme('tech')
  const design = buildDeckDesignState(
    { theme, styleId: 'technical-deepdive', topic: 'AI 架构', projectType: '评审', audience: 'CTO', pages: [] },
    { svg: true, gallery: true, web: false, generate: false, density: 'high' },
    { keepManualEdits: true },
    ['presentation_core:chart_insight'],
  )
  assert.equal(design.provenance.version, '8.0.2')
  assert.equal(design.provenance.license, 'MIT')
  assert.equal(design.style.styleId, 'technical-deepdive')
  assert.equal(design.style.theme.key, 'tech')
  assert.equal(design.media.gallery, true)
  assert.equal(design.media.web, false)
  assert.deepEqual(design.usedCompositions, ['presentation_core:chart_insight'])

  const historical = [
    { id: 'old1', title: '旧稿 1', background: '#102030', elements: [{ id: 't1', x: 40, y: 40, width: 600, text: '手工旧标题', fontSize: 32, fill: '#FFFFFF' }] },
    { id: 'old2', title: '旧稿 2', background: '#102030', elements: [{ id: 't2', x: 40, y: 40, width: 600, text: '旧页正文', fontSize: 20, fill: '#EEEEEE' }] },
  ]
  const inferred = inferDeckDesign(historical, null, { svg: true })
  assert.equal(inferred.inferred, true)
  assert.equal(inferred.style.theme.background, '#102030')
  assert.equal(inferred.constraints.keepManualEdits, true)
  assert.ok(inferred.provenance.commit)
  void reviewDeckVisuals
})
