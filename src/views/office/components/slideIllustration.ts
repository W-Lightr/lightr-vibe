import type { DeckSpec, SlideSpec } from './deckTemplates'
import { blendHex, isDarkColor } from './slideColor.ts'
import { themeDesignProfile } from './slideTheme.ts'

/** 幻灯片只能选取内置图形。资料文字仅参与题材和构图选择，不得插入 SVG。 */
function sceneFor(subject: string) {
  if (/风电|风力|能源|绿色|低碳|电力|wind|energy|power/i.test(subject)) return 'wind'
  if (/芯片|算力|智能|技术|数据|计算|网络|系统|算法|科技|软件|数字|编程|chip|tech|data|\bai\b/i.test(subject)) return 'chip'
  if (/城市|建筑|楼宇|商业|经济|市场|业务|公司|发展|金融|产业|city|urban|market|business/i.test(subject)) return 'city'
  if (/太空|星球|宇宙|天文|航天|未来|探索|行星|space|planet/i.test(subject)) return 'orbit'
  if (/植物|自然|农业|健康|生活|生态|环境|生长|生物|园艺|health|nature|plant/i.test(subject)) return 'leaf'
  if (/山|水|旅游|文化|旅程|户外|海|江|河|川|风景|landscape|travel/i.test(subject)) return 'peaks'
}

function color(value: string, fallback: string) {
  return /^#[a-f\d]{6}$/i.test(value) ? value : fallback
}

function repeat(n: number, draw: (i: number) => string) {
  return Array.from({ length: n }, (_, i) => draw(i)).join('')
}

function isPortrait(item: SlideSpec) {
  return item.kind === 'cover' || item.kind === 'closing' || item.layout === 'image-full'
}

/** 内部坐标 400×500。正文图裁掉上下各 50 单位，主视觉始终位于中间安全区。 */
export function illustrationSvg(spec: DeckSpec, index: number): string {
  const item = spec.pages[index]
  const profile = themeDesignProfile(spec.theme)
  const subject = [item.title, item.imageQuery, item.subtitle].join(' ')
  const scene = sceneFor(subject) ?? (item.kind === 'cover' ? sceneFor(spec.topic) : undefined) ?? profile.illustrationFallback
  const accent = color(spec.theme.accent, '#3989e9')
  const bg = color(spec.theme.background, '#ffffff')
  const fg = color(spec.theme.text, '#10243c')
  const dark = isDarkColor(bg)
  const ink = dark ? bg : fg
  const paper = dark ? fg : bg
  const themeSalt = Array.from(String(spec.theme.key ?? '')).reduce((n, c) => n + c.charCodeAt(0), 0)
  const seed = Array.from(subject.slice(0, 80)).reduce((n, c) => n + c.charCodeAt(0), 53 * index) + themeSalt * 17
  const sun = 100 + seed % 195
  const sunTone = dark ? paper : accent
  const sunOpacity = dark ? 1 : 0.3
  const landscape = `
    <circle cx="${sun}" cy="178" r="96" fill="${sunTone}" opacity="${sunOpacity}"/>
    <path d="M0 254L84 182L110 211L142 187L211 261L290 194L310 215L400 124V500H0Z" fill="${accent}" opacity=".58"/>
    <path d="M0 186L39 210L93 175L195 263L250 231L324 270L400 226V500H0Z" fill="${accent}"/>
    <path d="M49 204L93 175L130 207L97 192L85 206L84 194Z" fill="${paper}"/>
    <path d="M0 272Q98 206 205 280T400 260V500H0Z" fill="${ink}" opacity=".55"/>
    <path d="M0 306Q110 367 259 292T400 285V500H0Z" fill="${ink}"/>
    <path d="M174 313Q313 340 205 370T324 500H82Q-4 414 168 383T174 313Z" fill="${accent}"/>
    <path d="M174 313Q308 338 175 373T81 500" fill="none" stroke="${paper}" stroke-width="3"/>
    ${repeat(4, i => `<path d="M0 ${320 + 14 * i}q92 45 165 23" fill="none" stroke="${paper}" opacity=".4"/>`)}`

  let drawing: string
  if (scene === 'abstract') {
    const slope = -15 - seed % 27
    drawing = `<rect width="400" height="500" fill="${ink}"/>
      <circle cx="${sun}" cy="180" r="98" fill="${accent}"/>
      <g transform="rotate(${slope} 200 250)">
        ${repeat(26, i => `<path d="M-180 ${180 + 11 * i} Q100 ${-50 + 21 * i} 220 ${270 + i * 6} T640 ${140 + i * 16}"
          fill="none" stroke="${i % 6 === 0 ? accent : paper}" stroke-width="${1 + i / 18}" opacity="${.95 - i / 44}"/>`)}
      </g>
      <circle cx="${400 - sun}" cy="348" r="18" fill="${paper}"/>`
  } else if (scene === 'wind') {
    drawing = landscape + [1, .58, .4].map((scale, i) => `
      <g transform="translate(${[124, 280, 344][i]} ${[142, 193, 216][i]}) scale(${scale})">
        <path d="M-2 0H2L6 169H-6Z" fill="${ink}"/>
        ${repeat(3, blade => `<path transform="rotate(${blade * 120 + seed % 75})" d="M-2 0L-6 -25L1 -100L5 -31L3 0Z" fill="${ink}"/>`)}
        <circle r="7" fill="${accent}" stroke="${ink}" stroke-width="3"/>
      </g>`).join('')
  } else if (scene === 'city') {
    drawing = `
      <circle cx="${sun}" cy="162" r="94" fill="${sunTone}" opacity="${sunOpacity}"/>
      ${repeat(13, i => `<rect x="${i * 32}" y="${171 + (i * 73 + seed) % 124}" width="32" height="280" fill="${accent}" opacity=".42"/>`)}
      ${repeat(6, i => {
        const top = 109 + ((seed + i * 59) % 171)
        return `<g transform="translate(${i * 72 - 14} ${top})">
          <path d="M0 17L47 0V382H0Z" fill="${ink}"/>
          <path d="M47 0L72 14V382H47Z" fill="${accent}"/>
          ${repeat(4, col => `<path d="M${7 + 10 * col} 24V340" stroke="${paper}" opacity=".85" stroke-width="2" stroke-dasharray="5 6"/>`)}
        </g>`
      })}
      <path d="M0 370Q220 381 400 309V500H0Z" fill="${ink}"/>
      ${repeat(6, i => `<path d="M-8 ${376 + i * 24}Q240 376 405 ${318 + i * 10}" stroke="${i === 2 ? paper : accent}" stroke-width="${i + 1}" fill="none"/>`)}`
  } else if (scene === 'chip') {
    drawing = `<rect width="400" height="500" fill="${ink}"/>
      ${repeat(21, i => `<path d="M${i * 20} 0V500M0 ${50 + i * 20}H400" stroke="${accent}" opacity=".14"/>`)}
      <g transform="translate(200 250)">
        ${repeat(4, side => `<g transform="rotate(${side * 90})">
          ${repeat(9, i => {
            const x = (i - 4) * 16
            const y = 160 + (seed + side * 25 + i * 61) % 75
            return `<path d="M${x} -82V-110L${2 * x} -147V-${y}" fill="none" stroke="${accent}" stroke-width="2"/>
              <circle cx="${2 * x}" cy="-${y}" r="4" fill="${i % 3 ? accent : paper}"/>`
          })}
        </g>`)}
        <rect x="-85" y="-85" width="170" height="170" rx="18" stroke="${paper}" stroke-width="2" fill="${ink}"/>
        <rect x="-74" y="-74" width="148" height="148" rx="11" fill="${accent}"/>
        ${repeat(3, i => `<path transform="translate(0 ${26 - i * 26})" d="M-52 0L0 -27L52 0L0 27Z" fill="${i === 2 ? paper : ink}" stroke="${accent}" stroke-width="5"/>`)}
      </g>`
  } else if (scene === 'orbit') {
    drawing = `<rect width="400" height="500" fill="${ink}"/>
      ${repeat(60, i => `<circle cx="${(i * 53 + seed) % 400}" cy="${(i * i * 17 + seed) % 500}" r="${1 + i % 3 / 2}" fill="${paper}"/>`)}
      <g transform="translate(200 250) rotate(${-42 + seed % 22})">
        ${repeat(4, i => `<ellipse rx="${184 + i * 35}" ry="${55 + i * 18}" stroke="${paper}" opacity=".45" fill="none"/>`)}
        <circle r="119" fill="${accent}"/>
        <path d="M-119 0A119 119 0 0 1 119 0Q59 -135 -119 0" fill="${paper}"/>
        <path d="M-119 0A119 119 0 0 0 119 0Q-53 102 -119 0" fill="${ink}" opacity=".55"/>
        <path d="M-220 0a220 72 0 0 0 440 0" stroke="${paper}" stroke-width="5" fill="none"/>
        <circle cx="156" cy="-88" r="19" fill="${accent}"/>
      </g>`
  } else if (scene === 'leaf') {
    drawing = `<circle cx="${sun}" cy="191" r="142" fill="${sunTone}" opacity="${dark ? 1 : 0.26}"/>
      <path d="M200 500Q136 308 222 75" fill="none" stroke="${ink}" stroke-width="5"/>
      ${repeat(5, i => `<g transform="translate(${[200, 185, 177, 176, 182][i]} ${144 + i * 65}) scale(${(i % 2 ? -1 : 1) * (.72 + .07 * i)} 1)">
        <path d="M0 0Q30 -91 187 -108Q149 16 0 0" fill="${i % 2 ? ink : accent}"/>
        <path d="M0 0L165 -94M42 -24L62 -65M75 -43L115 -35M97 -55L111 -83" stroke="${paper}" stroke-width="2" fill="none"/>
      </g>`)}`
  } else {
    drawing = landscape + repeat(3, i => `<path d="M${60 + 28 * i} ${92 + i % 2 * 19}q8 -3 12 5q4 -8 12 -5" stroke="${ink}" stroke-width="2" fill="none"/>`)
  }
  const skyBottom = dark ? blendHex(bg, accent, 0.24) : blendHex(paper, accent, profile.key === 'minimal' ? 0.2 : 0.34)
  const themedOverlay = profile.key === 'tech'
    ? `<g opacity=".2">${repeat(6, i => `<path d="M0 ${80 + i * 70}H400" stroke="${paper}" stroke-width="1" stroke-dasharray="4 8"/>`)}</g>`
    : profile.key === 'warm'
      ? `<g opacity=".28"><circle cx="${60 + seed % 40}" cy="${74 + seed % 28}" r="64" fill="${accent}"/><circle cx="${330 - seed % 30}" cy="${432 - seed % 25}" r="88" fill="${paper}"/></g>`
      : profile.key === 'minimal'
        ? `<g opacity=".2"><rect x="0" y="${360 + seed % 30}" width="400" height="2" fill="${ink}"/></g>`
        : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 ${isPortrait(item) ? 0 : 50} 400 ${isPortrait(item) ? 500 : 400}" width="640" height="${isPortrait(item) ? 800 : 640}">
    <defs>
      <linearGradient id="sky" x2="0" y2="1"><stop stop-color="${accent}"/><stop offset=".68" stop-color="${skyBottom}"/></linearGradient>
    </defs>
    <rect width="400" height="500" fill="url(#sky)"/>
    <g transform="${index % 2 ? 'translate(400 0) scale(-1 1)' : 'translate(0 0)'}">${drawing}${themedOverlay}</g>
  </svg>`
}

/** 只在本地栅格化受控 SVG，确保预览、Konva 与 PPTX 读取相同像素。 */
export async function illustrateSlide(spec: DeckSpec, index: number): Promise<string> {
  const image = new Image()
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(illustrationSvg(spec, index))
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法绘制插画')
  ctx.drawImage(image, 0, 0)
  const png = canvas.toDataURL('image/png')
  if (png.length <= 100_000) return png
  // 草稿与演示共享本地存储配额。复杂线稿降低采样尺寸，避免整套图占满空间。
  canvas.width = 480
  canvas.height = isPortrait(spec.pages[index]) ? 600 : 480
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/png')
}

/**
 * 裁切图片到版位比例，不把远程 URL 或外部 SVG 交给图片解码器。
 * 传入 targetLogical（与模板画框逻辑宽高一致）时输出整数 2*width × 2*height 画布，
 * 使 naturalWidth/naturalHeight 与画框 width/height 浮点严格相等。
 */
export async function fitSlideImage(
  src: string,
  item: SlideSpec,
  targetLogical?: { width: number; height: number },
  cropMode: 'cover' | 'contain' = 'cover',
): Promise<string> {
  if (!/^data:image\/(?:jpeg|png|webp|gif|bmp);base64,/i.test(src)) throw new Error('不支持的配图格式')
  const image = new Image()
  image.src = src
  await image.decode()
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法裁切图片')
  if (targetLogical && targetLogical.width > 0 && targetLogical.height > 0) {
    canvas.width = Math.round(targetLogical.width * 2)
    canvas.height = Math.round(targetLogical.height * 2)
    if (cropMode === 'contain') {
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      const scale = Math.min(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight)
      const dw = image.naturalWidth * scale
      const dh = image.naturalHeight * scale
      ctx.drawImage(image, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh)
      return canvas.toDataURL('image/png')
    }
    const ratio = canvas.width / canvas.height
    const width = Math.min(image.naturalWidth, image.naturalHeight * ratio)
    const height = width / ratio
    ctx.drawImage(image, (image.naturalWidth - width) / 2, (image.naturalHeight - height) / 2,
      width, height, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.86)
  }
  const ratio = isPortrait(item) ? .8 : 1
  const width = Math.min(image.naturalWidth, image.naturalHeight * ratio)
  const height = width / ratio
  canvas.width = Math.min(800, Math.round(width))
  canvas.height = Math.round(canvas.width / ratio)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(image, (image.naturalWidth - width) / 2, (image.naturalHeight - height) / 2,
    width, height, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', .86)
}
