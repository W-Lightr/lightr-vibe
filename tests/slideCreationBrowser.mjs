// Run after pnpm dev. Exercise the actual conversation, controls, layouts and recovery with deterministic completions.
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import JSZip from 'jszip'

const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const page = await browser.newPage()
  page.on('pageerror', error => console.error(error))
  await page.route('**/office', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }))
  await page.goto('http://localhost:' + (process.argv[2] || '1420') + '/office')
  const result = await page.evaluate(async () => {
    const base = '/src/views/office/components/'
    const { useSlideCreation } = await import(base + 'useSlideCreation.ts')
    const { default: Card } = await import(base + 'SlideCreationCard.vue')
    const { lightrAgentService } = await import('/src/services/lightrAgentService.ts')
    const { createApp, h, ref, nextTick } = await import(performance.getEntriesByType('resource').find(r => r.name.includes('/deps/vue.js')).name)
    const replies = [
      { question: '给谁看？' },
      { topic: '能源', pages: [
        { kind: 'cover', title: '能源', subtitle: '报告' },
        { kind: 'content', title: '要点', points: ['发电', '用电'] },
        { kind: 'closing', title: '结论', subtitle: '降低能耗' },
      ] },
      { pages: [{ reuse: 1 }, { reuse: 3 }, { reuse: 2 }] },
    ]
    lightrAgentService.complete = async ({ system }) => ({
      text: JSON.stringify(system.includes('选择布局') ? { layout: 'process' } : replies.shift()),
    })
    const committed = []
    let fail = true
    const commit = async (slide, i) => {
      if (i === 1 && fail) {
        fail = false
        throw new Error('模拟中断')
      }
      if (i !== committed.length) throw new Error('重复提交')
      committed.push(slide)
    }
    let api
    const host = document.body.appendChild(document.createElement('div'))
    function mount() {
      const app = createApp({
        setup() {
          api = useSlideCreation('browser-test', ref([]), commit)
          return () => h(Card, {
            spec: api.live.value ?? api.state.spec, stage: api.state.stage,
            busy: api.busy.value, progress: api.state.progress, note: api.state.note,
            samples: api.samples.value, error: api.error.value, onAction: api.action,
          })
        },
      })
      app.mount(host)
      return app
    }
    let app = mount()
    await api.ready
    const ask = text => api.submit(text, [], false)
    const check = condition => {
      if (!condition) throw new Error(JSON.stringify([api.state.stage, api.error.value, host.innerText]))
    }
    await ask('做一份演示')
    check(api.state.stage === 'conversation' && api.state.transcript.at(-1).content === '给谁看？')
    await ask('给学生看')
    check(api.state.spec?.pages.length === 3)
    const initial = api.state.spec.pages[2].pageId
    await ask('把结论提前')
    check(api.state.spec.pages[1].pageId === initial)
    await ask('确认大纲')
    await nextTick()
    check(host.querySelector('[data-slide-stage="template"]') && host.querySelectorAll('svg[viewBox="0 0 960 540"]').length > 0)
    await ask('你推荐哪个？')
    check(api.state.stage === 'template')
    await ask('不要联网配图')
    check(!api.state.media.web)
    await ask('选第二个')
    check(api.state.stage === 'imagesource')
    check(!api.state.mediaConfirmed && api.samples.value.length === 0 && committed.length === 0)
    check(host.innerText.includes('这份 PPT 的图片从哪里来？'))
    check(!/ppt-master/i.test(host.innerText))
    // 未确认图片来源前 generate/preview 均不得绕过
    await api.action('generate')
    await api.action('preview')
    check(api.state.stage === 'imagesource' && committed.length === 0 && api.samples.value.length === 0)
    api.setMedia({ ...api.state.media, svg: true })
    await api.action('confirm-imagesource')
    check(api.state.stage === 'preview' && api.state.mediaConfirmed)
    await api.action('preview')
    await nextTick()
    check(!api.error.value && api.samples.value.length === 3 && committed.length === 0)
    await api.action('generate')
    check(api.state.stage === 'paused' && committed.length === 1)
    app.unmount()
    app = mount()
    await api.ready
    check(api.state.progress === 1 && api.state.stage === 'paused')
    await api.action('resume')
    check(api.state.stage === 'done')
    check(!await api.submit('精简当前页', [], true))
    await api.action('restart')
    replies.push({ pages: [{ kind: 'cover', title: '测试', subtitle: '暂停' }, { kind: 'closing', title: '完成', subtitle: '结束' }] })
    const titles = committed.map(slide => slide.title)
    committed.length = 0
    await ask('制作一份暂停测试演示')
    await api.action('confirm')
    await ask('极简白')
    check(api.state.stage === 'imagesource')
    // 文字“直接生成”不可绕过图片来源步骤；文字“不配图”是明确的来源确认
    await ask('直接生成')
    check(api.state.stage === 'imagesource' && committed.length === 0)
    await ask('不配图')
    check(api.state.stage === 'preview' && api.state.media.noImage === true && !api.state.media.svg && !api.state.media.web)
    const generating = api.action('generate')
    while (api.busy.value && !committed.length) await new Promise(resolve => setTimeout(resolve, 5))
    await api.action('pause')
    await generating
    check(api.state.stage === 'paused' && committed.length === 1)
    await api.action('resume')
    check(api.state.stage === 'done' && committed.length === 2)
    app.unmount()
    return titles
  })
  assert.deepEqual(result, ['能源', '结论', '要点'])
  // Exercise the real panel input and click handlers with a mocked desktop model.
  await page.evaluate(async () => {
    const { default: Editor } = await import('/src/views/office/components/SlideEditor.vue')
    const { engineService } = await import('/src/services/engineService.ts')
    const { lightrAgentService } = await import('/src/services/lightrAgentService.ts')
    const dependency = name => performance.getEntriesByType('resource').find(r => r.name.includes('/deps/' + name + '.js')).name
    const { createApp, h } = await import(dependency('vue'))
    const { createPinia } = await import(dependency('pinia'))
    const { NMessageProvider } = await import(dependency('naive-ui'))
    engineService.list = async () => [{ agentType: 'lightr_agent', name: 'Lightr', enabled: true, available: true }]
    engineService.defaultGet = async () => 'lightr_agent'
    lightrAgentService.complete = async () => ({ text: JSON.stringify({
      pages: [{ kind: 'cover', title: '产品发布', subtitle: '介绍' }, { kind: 'closing', title: '总结', subtitle: '结束' }],
    }) })
    const server = { slides: [], activeSlideId: '', revision: 0, updatedAt: 0, design: null, history: [], appliedOps: new Map() }
    const clone = v => (v === null || v === undefined ? v : JSON.parse(JSON.stringify(v)))
    const snap = () => ({ deckId: 'office-slide-panel-test', slides: clone(server.slides), activeSlideId: server.activeSlideId, revision: server.revision, updatedAt: server.updatedAt, design: clone(server.design) })
    const bump = () => { server.revision += 1; server.updatedAt = Math.max(Date.now(), server.updatedAt + 1) }
    window.__mockServer = server
    window.__TAURI_INTERNALS__ = {
      invoke: async (command, args) => {
        window.__imgServiceCalls ??= []
        if (['image_search', 'image_fetch', 'image_generate'].includes(command)) window.__imgServiceCalls.push(command)
        if (command === 'image_settings_get') return { agentToolsEnabled: false }
        if (command === 'image_channels' || command === 'image_history') return []
        if (command === 'plugin:dialog|save') return 'mock.pptx'
        if (command === 'fs_write_binary') { window.savedPptx = args.bytes; return null }
        if (command === 'slide_deck_register' || (command === 'slide_deck_update' && !args.expectedSlides)) {
          if (JSON.stringify(server.slides) !== JSON.stringify(args.slides)) {
            server.slides = clone(args.slides)
            bump()
          }
          server.activeSlideId = args.activeSlideId
          return snap()
        }
        if (command === 'slide_deck_update' && args.expectedSlides) {
          const pages = clone(args.slides)
          const idx = pages.findIndex(p => p.id === args.activeSlideId)
          if (JSON.stringify(server.slides) !== JSON.stringify(args.expectedSlides)) throw new Error('画布已变更，请核对后重试')
          server.history.push({ kind: 'replace', targetId: pages[idx]?.id, before: clone(server.slides[idx]), after: clone(pages[idx]) })
          server.slides = pages
          server.activeSlideId = args.activeSlideId
          bump()
          window.commits.push(pages.at(-1).title)
          return snap()
        }
        if (command === 'slide_deck_apply_pages') {
          const req = args.request
          if (server.appliedOps.has(req.operationId)) {
            return { state: snap(), applied: false, operationId: req.operationId, revision: server.revision, affectedSlideIds: [] }
          }
          if (req.expectedRevision !== undefined && req.expectedRevision !== server.revision) {
            throw new Error(`conflict:revision:expected=${req.expectedRevision},actual=${server.revision}`)
          }
          const cur = clone(server.slides)
          const p = clone(req.pages[0])
          if (req.mode === 'replace_placeholder') {
            server.history.push({ kind: 'replace_placeholder', beforeSlides: cur, afterPages: [clone(p)] })
            server.slides = [p]
          } else if (req.mode === 'replace') {
            const i = cur.findIndex(x => x.id === req.targetSlideId)
            if (i < 0 || (req.expectedPage && JSON.stringify(cur[i]) !== JSON.stringify(req.expectedPage))) throw new Error('conflict:target_modified')
            server.history.push({ kind: 'replace', targetId: req.targetSlideId, before: cur[i], after: clone(p) })
            server.slides[i] = p
          } else {
            let pos = cur.length
            if (req.beforeSlideId === null) pos = 0
            else if (typeof req.beforeSlideId === 'string') pos = cur.findIndex(x => x.id === req.beforeSlideId) + 1
            if (pos < 0) pos = cur.length
            server.history.push({ kind: 'insert', ids: req.pages.map(x => x.id), pages: clone(req.pages) })
            server.slides.splice(pos, 0, ...clone(req.pages))
          }
          if (req.design) server.design = clone(req.design)
          server.appliedOps.set(req.operationId, p.id)
          bump()
          server.activeSlideId = p.id
          if (req.mode !== 'replace') window.commits.push(p.title)
          return { state: snap(), applied: true, operationId: req.operationId, revision: server.revision, affectedSlideIds: [p.id] }
        }
        if (command === 'slide_deck_undo') {
          const entry = server.history.pop()
          if (!entry) throw new Error('没有可撤销的 AI 修改')
          if (entry.kind === 'replace' || entry.kind === 'replace_placeholder') {
            const targets = entry.kind === 'replace_placeholder' ? [entry.afterPages[0]] : [entry.after]
            for (const t of targets) {
              const i = server.slides.findIndex(x => x.id === t.id)
              if (i < 0 || JSON.stringify(server.slides[i]) !== JSON.stringify(t)) {
                server.history.push(entry)
                throw new Error('生成页已被修改或移动，未撤销以保留手工编辑')
              }
            }
            if (entry.kind === 'replace_placeholder') server.slides = clone(entry.beforeSlides)
            else server.slides[server.slides.findIndex(x => x.id === entry.targetId)] = clone(entry.before)
          } else if (entry.kind === 'insert') {
            const ids = new Set(entry.ids)
            server.slides = server.slides.filter(p => !ids.has(p.id))
          } else if (entry.kind === 'legacy') {
            server.slides = clone(entry.slides)
          }
          bump()
          return snap()
        }
        if (command === 'slide_deck_get') return snap()
        if (command === 'slide_deck_save_design') { server.design = clone(args.design); return null }
        if (command === 'slide_deck_activate' || command === 'slide_design_ack' || command === 'slide_design_complete') return null
        if (command === 'slide_design_pending') return []
        return null
      },
      transformCallback: () => 1,
    }
    window.commits = []
    createApp({
      render: () => h(NMessageProvider, null, {
        default: () => h(Editor, { active: true, docId: 'panel-test', title: '演示' }),
      }),
    }).use(createPinia()).mount(document.body.appendChild(document.createElement('div')))
  })
  page.setDefaultTimeout(6000)
  await page.locator('textarea[placeholder*="演示内容"]').fill('帮我制作一份产品发布演示')
  await page.locator('textarea[placeholder*="演示内容"]').press('Enter')
  await page.getByRole('button', { name: '确认大纲', exact: true }).click()
  await page.locator('[data-slide-stage="template"] .grid button').first().click()
  await page.locator('[data-slide-stage="imagesource"]').waitFor()
  assert.deepEqual(await page.evaluate(() => window.commits), [])
  assert.equal(await page.locator('[data-image-source-question]').innerText(), '这份 PPT 的图片从哪里来？')
  assert.equal(await page.locator('[data-image-source-confirm]').isDisabled(), true, 'confirm disabled until explicit source chosen')
  assert.deepEqual(await page.evaluate(() => window.__imgServiceCalls), [], 'no image service called before source confirmation')

  // 文字“直接生成”不得绕过图片来源步骤
  const imgSourceChat = page.locator('textarea[placeholder*="演示内容"], textarea[placeholder*="图片来源"]')
  await imgSourceChat.fill('直接生成')
  await imgSourceChat.press('Enter')
  await page.waitForTimeout(300)
  assert.equal(await page.locator('[data-slide-stage="imagesource"]').isVisible(), true, 'text 直接生成 must not bypass imagesource confirmation')
  assert.deepEqual(await page.evaluate(() => window.commits), [])

  // 勾选 SVG 并点确认继续后才进入 preview
  await page.locator('[data-source-option="svg"] input[type="checkbox"]').check()
  assert.equal(await page.locator('[data-image-source-confirm]').isEnabled(), true)
  await page.locator('[data-image-source-confirm]').click()
  await page.locator('[data-slide-stage="preview"]').waitFor()
  assert.deepEqual(await page.evaluate(() => window.commits), [])
  assert.deepEqual(await page.evaluate(() => window.__imgServiceCalls), [], 'source confirmation itself made zero image service calls')
  assert.equal(await page.getByRole('checkbox', { name: 'SVG 插画' }).isChecked(), true)
  assert.equal(await page.getByRole('checkbox', { name: 'AI 生图' }).isDisabled(), true)
  assert.equal(await page.getByRole('checkbox', { name: '联网配图' }).isChecked(), false)
  await page.getByRole('button', { name: '先看样页' }).click()
  await page.getByText(/样页已就绪/).waitFor()
  const sample = await page.locator('[data-slide-stage="preview"] img').first().getAttribute('src')
  assert.equal(await page.evaluate(() => window.commits.length), 0)
  await page.getByRole('button', { name: '开始生成' }).click()
  await page.locator('[data-slide-stage="done"]').waitFor()
  assert.deepEqual(await page.evaluate(() => window.commits), ['产品发布', '总结'])
  const draft = await page.evaluate(() => JSON.parse(localStorage.getItem('lightr.office.slideDraft.v2.panel-test')))
  assert.equal(draft.slides[0].elements[0].text, '产品发布')
  assert.equal(draft.generation.pageIds.length, 2)
  assert.ok(draft.slides[0].images[0].src === sample)
  assert.match(draft.slides[0].images[0].src, /^data:image\/(?:png|jpeg);base64,/)
  assert.equal(draft.design?.provenance?.commit, '55c6df11c0f2655093904960d2f6692027ae124f')
  const chat = page.locator('textarea[placeholder*="演示内容"]')
  const imageCard = page.locator('[data-slide-image-edit]')
  async function edit(text, button) {
    await chat.fill(text)
    await chat.press('Enter')
    await imageCard.getByRole('button', { name: button, exact: true }).click()
    try {
      await imageCard.waitFor({ state: 'hidden', timeout: 6000 })
    } catch (err) {
      const dbg = await page.evaluate(() => JSON.parse(localStorage.getItem('lightr.office.slideDraft.v2.panel-test')).slides.map(s => ({ t: s.title, layout: s.design?.layoutRef, els: s.elements.map(e => [Math.round(e.x), Math.round(e.y), Math.round(e.width), e.fontSize, e.text.slice(0, 10)]) })))
      throw new Error('image card did not close: ' + (await imageCard.innerText()) + ' | boxes=' + JSON.stringify(dbg) + ' | ' + String(err))
    }
    const updated = await page.evaluate(() => JSON.parse(localStorage.getItem('lightr.office.slideDraft.v2.panel-test')))
    assert.ok(JSON.stringify(updated.slides[0]) === JSON.stringify(draft.slides[0]))
    return updated.slides[1]
  }
  const added = await edit('给第 2 页右侧加一张城市图片', '插入图片')
  assert.equal(added.images.length, 1)
  assert.ok(added.images[0].x >= 480)
  const replaced = await edit('替换第 2 页的图片为风力发电', '替换图片')
  assert.equal(replaced.images[0].id, added.images[0].id)
  assert.ok(replaced.images[0].src !== added.images[0].src)
  const removed = await edit('删除第 2 页的第 1 张图片', '删除图片')
  assert.equal(removed.images.length, 0)
  assert.deepEqual(removed.elements, draft.slides[1].elements)
  await page.getByRole('button', { name: '文件', exact: true }).click()
  await page.getByText(/^导出 /).first().click()
  await page.waitForFunction(() => window.savedPptx?.length > 0)
  const zip = await JSZip.loadAsync(Uint8Array.from(await page.evaluate(() => window.savedPptx)))
  assert.match(await zip.file('ppt/slides/slide1.xml').async('text'), /<p:pic>/)
  assert.doesNotMatch(await zip.file('ppt/slides/slide2.xml').async('text'), /<p:pic>/)
  const notes1Xml = await zip.file('ppt/notesSlides/notesSlide1.xml').async('text')
  assert.match(notes1Xml, /本地 SVG 插画/)
  assert.doesNotMatch(notes1Xml, /ppt-master|skills[\\/]ppt-master|55c6df11|editorial_bleed|presentation_core/i)
  assert.doesNotMatch(await page.locator('body').innerText(), /ppt-master|skills[\\/]ppt-master|55c6df11|consulting-decision/i)
  // The original ribbon paths still work alongside chat-driven editing.
  await page.evaluate(async () => {
    const { lightrAgentService } = await import('/src/services/lightrAgentService.ts')
    lightrAgentService.complete = async () => ({text:'city skyline'})
    const sample=document.createElement('canvas').toDataURL()
    const original=window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke=async (cmd,args)=>{
      if(cmd==='plugin:dialog|open')return 'demo.png'
      if(cmd==='fs_read_binary')return Array.from(atob(sample.split(',')[1]),c=>c.charCodeAt(0))
      if(cmd==='image_search')return [{url:'https://example.com/test.jpg',width:800,height:500,author:'TestAuthor'}]
      if(cmd==='image_fetch')return {dataUrl:sample}
      return original(cmd,args)
    }
  })
  const checkCount = n=>page.waitForFunction(n=>JSON.parse(localStorage.getItem('lightr.office.slideDraft.v2.panel-test')).slides.flatMap(s=>s.images||[]).length===n,n)
  await page.locator('[title="为当前页搜索并插入配图"]').click()
  await checkCount(2)

  await page.getByText('插入',{exact:true}).first().click()
  await page.locator('[title="插入本机图片"]').click()
  await checkCount(3)
  console.log('Slide creation, image edit, ribbon and PPTX export browser checks passed')
} finally {
  await browser.close()
}
