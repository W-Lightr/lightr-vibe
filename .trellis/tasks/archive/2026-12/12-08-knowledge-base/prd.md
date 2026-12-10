# 知识库（LLM Wiki）移植

## Goal

在 lightr-vibe 内落地一套与 open-vetta `runtime-knowledge` 同构的本地知识库：
用户把原始文件放进 `raws/<kbId>/`，后台加工会话把每个文件转成结构化的 wiki 页，
agent 通过标签、自动目录、`[[id]]` 链接和 grep 检索，不引入向量库。

## Requirements

### R1 数据契约

- 知识库根目录：`<app-data>/lightr-vibe/knowledges/`（复用 `storage` 命名空间）。
- 布局：`raws/<kbId>/**`、`wiki/**/*.md`、`indexes/INDEX.md`、`manifest.json`、
  `tags.json`、`failures.json`、`settings.json`。
- wiki 页 frontmatter 为封闭 schema，固定 10 字段：
  `id / source / source_path / source_hash / tags / title / summary / created_at / updated_at / orphaned_at`。
- 唯一真相源是 frontmatter；`manifest.json` / `tags.json` / `indexes/INDEX.md` 必须可重建。

### R2 摄入

- 惰性轮询（可配 0/3/5/10/30 分钟，0 = 仅手动），不做实时文件监听。
- 四态 diff：exact（跳过）、moved（纯元数据更新）、changed（按旧 id 就地更新）、
  added（新建）、deleted（标孤儿）。
- 孤儿 n+1 回收：第 N 轮标记，第 N+1 轮交给 agent 复判后物理删除。
- 加工按批（默认 20 文件 / 8MB）并发执行，默认并发 3。
- 每个原始文件对应恰好一个 wiki 页（1:1）。
- 加工失败按 `source_path` 计数，连续 3 次隔离；内容 hash 变化自动解封。

### R3 Agent 工具

- 通过伴生 MCP（`lightr-kb-mcp`）暴露：`kb_write_page`、`kb_filter_by_tags`、
  `kb_list_available_tags`。
- `kb_write_page` 是唯一写入口：校验 schema、分配稳定 id、upsert、刷新缓存；
  通用 write/edit 不得直接写 `wiki/`。
- `kb_filter_by_tags` 支持 `all`（交）/ `any`（并）/ `none`（补），排除孤儿页。

### R4 检索

- 标签过滤、`indexes/INDEX.md` 导航、wiki 树遍历、`[[id]]` 跳转、grep 全文。
- 不引入 embedding / 向量库。

### R5 桌面

- 新增「知识库」页面：库列表、文件树、导入文件/文件夹、加工状态
  （processed/stale/failed/unprocessed）、立即整理、重试失败、清空 wiki。
- 设置：启用开关、轮询间隔、加工模型、并发数。
- 加工期间显示进度徽标；完成后刷新文件状态。

### R6 兼容与安全

- 路径必须限制在知识库根目录内（复用 `storage::ensure_inside` / `is_safe_segment`）。
- 加工会话为无头 ACP 会话，权限自动放行，但只在知识库根目录内读写。
- 不修改用户原始文件；raws 只读。

## Acceptance Criteria

- [ ] `cargo test` 覆盖 frontmatter、四态 diff、upsert、tag 过滤、index map、失败隔离。
- [ ] 新建库 → 导入 2 个文件 → 立即整理 → 生成 2 个 wiki 页，`indexes/INDEX.md` 含两页。
- [ ] 修改一个原始文件 → 下一轮只重加工该页，page id 与 created_at 不变。
- [ ] 重命名原始文件（内容不变）→ 只更新 frontmatter，不调用 LLM。
- [ ] 删除原始文件 → 本轮标孤儿，下一轮删除并清理空目录。
- [ ] 连续 3 轮写不出页的文件被隔离，状态显示 failed；改内容后自动重试。
- [ ] `kb_filter_by_tags` 的 all/any/none 语义正确，孤儿页不出现在结果里。
- [ ] 加工会话能在会话列表回看，且不污染 `raws/`。
- [ ] `pnpm build`（vue-tsc）与 `cargo check` 通过。

## Out of Scope

- 向量 / embedding 检索。
- 远程数据源（网盘、URL 抓取）。
- 多用户 / 云同步。
- wiki 页的增量编辑（本期整页 upsert）。
- 知识库健康 lint（矛盾/过期检查）——留待后续任务。
