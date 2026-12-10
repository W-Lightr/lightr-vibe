# 技术设计：知识库（LLM Wiki）

## 1. 与 open-vetta 的映射

| open-vetta | lightr-vibe | 说明 |
|---|---|---|
| `packages/runtime-knowledge/src/domain/*` | `src-tauri/src/knowledge/domain.rs` | 纯逻辑，1:1 移植，补 Rust 单测 |
| `.../storage/file-knowledge-store.ts` | `src-tauri/src/knowledge/store.rs` | std IO + `storage` 原子写 |
| `.../writer/knowledge-page-writer.ts` | `src-tauri/src/knowledge/writer.rs` | 进程内 `Mutex` 串行提交 |
| `.../processing/ingest-round.ts` | `src-tauri/src/knowledge/ingest.rs` | prepare/finalize/rebuild |
| `.../processing/batch-planner.ts` | `ingest.rs` | 20 文件 / 8MB 装箱 |
| `apps/desktop/src/main/knowledge/poller.ts` | `src-tauri/src/knowledge/poller.rs` | 独立线程 + 单飞锁 |
| `apps/desktop/src/main/knowledge/raws-lock.ts` | 不移植 | Windows 无效；改为工具路径白名单 |
| coding-agent 原生 `kb_*` 工具 | `lightr-kb-mcp` 伴生 MCP | 四个引擎统一 |
| `createAgentSession` | `acp::run_knowledge_turn` | 复用无头 ACP turn + 自动放行权限 |

## 2. 目录与数据契约

根目录：`<app-data>/lightr-vibe/lightr-vibe/knowledges/`（由 `storage` 现有命名空间推导；
实际路径通过 `knowledge_root()` 单一函数解析，便于测试覆盖）。

```
knowledges/
├── raws/<kbId>/**            # 原始文件，只读
├── wiki/**/*.md              # 加工产物
├── indexes/INDEX.md          # 自动生成
├── manifest.json             # 缓存
├── tags.json                 # 缓存
├── failures.json             # 加工失败/隔离
└── settings.json             # 轮询间隔/模型/并发/开关
```

frontmatter 封闭 10 字段，固定输出顺序。YAML 解析/序列化用 `yaml-rust2`，
按字段顺序构造 `LinkedHashMap`，字符串统一双引号转义，保证序列化稳定。

`id` 使用 `storage::new_id("kbpage")`（`kbpage-xxxxxxxx`），满足「稳定、与路径解耦」，
不引入 uuid 直接依赖。

## 3. Rust 模块

```
src-tauri/src/knowledge/
├── mod.rs        // 模块导出、事件名、root 解析
├── domain.rs     // 类型 + frontmatter + diff + upsert + tags + index map + failures
├── store.rs      // 路径、扫描、原子写、缓存读写、空目录清理
├── writer.rs     // KnowledgePageWriter：PageIndex + 全局串行提交
├── ingest.rs     // prepare_round / finalize_round / rebuild_all_caches / batch
├── settings.rs   // KnowledgeSettings 读写与归一化
├── mcp.rs        // 伴生 MCP 回环路由的工具实现
├── poller.rs     // 定时线程、单飞、事件广播
├── service.rs    // 一轮加工编排：diff → 批次 → 无头 ACP turn → 收尾
└── commands.rs   // tauri::command 边界
```

`domain.rs` 不触 IO；`store.rs` 所有函数显式接收 `root: &Path`，便于用临时目录测试。

## 4. 四态 diff

判定顺序固定：exact → moved（同 hash 换 path）→ changed（同 path 换 hash）→
added（剩余 current）→ deleted（剩余 live prior）。
`plan_orphans` 以 `orphaned_at < round_started_at` 判定上一轮孤儿。

`source_hash + source_path` 是复合身份：同一内容复制到两个路径，各自一页。

## 5. 加工编排

加工**统一使用应用默认引擎**（`engine::default_engine_wire()`）；设置页只选择该引擎的模型，
不再单独维护加工引擎。模型列表由 ACP 探针（`acp_probe_options`）获取，与新建会话同源。

```
poller tick
  → prepare_round(root, now)
      ├─ scan wiki → rebuild manifest（基线不读 manifest.json）
      ├─ scan raws → diff
      ├─ moved：改 frontmatter
      ├─ deleted：标 orphaned_at
      └─ 过滤已隔离项
  → 若 added/changed 为空且无孤儿：结束
  → plan_batches（20 文件 / 8MB）
  → 并发（默认 3）跑批次：
      ├─ conn_id = "kb-<round>-<n>"
      ├─ acp::run_knowledge_turn(...)（无头、自动放行权限）
      │    prompt = 本轮文件清单 + 加工指南
      │    mcpServers = ask + browser + kb + 用户 MCP
      └─ 批次完成后 rebuild_all_caches
  → finalize_round：删除仍为孤儿的上一轮孤儿 + 清空目录 + 重建缓存
  → reconcile_round_failures
  → emit "knowledge://changed"
```

加工会话不写前端会话索引（与自动化一致），但 cwd 固定为
`knowledges/processing_records`，便于后续把会话 jsonl 暴露到 UI。

## 6. MCP 工具契约

伴生进程 `lightr-kb-mcp` 仅做 stdio ↔ 回环 socket 透传，参数：

```
lightr-kb-mcp --socket 127.0.0.1:<port> --token <secret> --conn-id <connId>
```

主进程 `companion_bridge` 新增 `CompanionKind::Knowledge`，工具名：

| 工具 | 入参 | 返回 |
|---|---|---|
| `kb_write_page` | `path, source, source_path, source_hash, tags, title, summary, body, id?` | `{action,id,path,movedFrom?}` |
| `kb_read_source` | `source_path, offset?, length?` | 提取后的文本片段（PDF 文本层 / 纯文本） |
| `kb_filter_by_tags` | `all?, any?, none?` | `{count,pages:[{id,path,title,summary,tags}]}` |
| `kb_list_available_tags` | 无 | `{tags:[{tag,count}]}` |

`kb_write_page` 由主进程执行：校验 schema、`resolve_upsert`、写入、更新内存索引。
写入路径必须落在 `wiki/` 内，非法路径直接返回错误。

`kb_read_source` 解决「模型不支持 PDF/Office 输入」：PDF 用 `pdf-extract` 提取文本层
（保留页标记），Office/OpenDocument/RTF/EPUB/CSV 用 `anydoc` 转 Markdown；
按字符 offset/length 分段返回。扫描件/图片没有文本层时明确报错，由 agent 建元信息页。

伴生进程启动参数带 `--write-tools true|false`：
- 加工会话：`true`，暴露三个工具；
- 普通会话（知识库启用且已有 wiki 页）：`false`，只暴露两个只读检索工具。

工具只注入加工会话；普通会话不注入，避免模型误写。

## 7. Tauri 命令

| 命令 | 说明 |
|---|---|
| `kb_list_bases` | 列出 `raws/` 下的库（含默认库） |
| `kb_list_dir(kb_id, rel_path)` | 单层目录 |
| `kb_create_base/rename_base/delete_base` | 库管理 |
| `kb_add_files(kb_id, paths, move)` | 导入文件/目录（copy 或 move） |
| `kb_delete_entry/rename_entry` | 文件管理 |
| `kb_file_statuses` | `source_path → {status,wikiPath?}` |
| `kb_settings_get/set` | 加工设置 |
| `kb_scan_now` | 手动触发一轮 |
| `kb_retry_failed` | 清隔离并立即重跑 |
| `kb_processing_status` | 是否在加工 |
| `kb_clear_wiki` / `kb_delete_wiki(kb_id, paths)` | 维护 |
| `kb_open_wiki_page(kb_id, rel_path)` | 读取 wiki 页正文（UI 预览） |

事件：`knowledge://changed`（payload `{reason}`）、`knowledge://processing`（bool）。

## 8. 前端

- 路由 `/knowledge`，挂 `WorkspaceShell`，侧栏加入口。
- 知识库页参考设计稿：标题下拉切换库 + 说明/Token 提示 + 刷新/网格列表切换/
  添加资料（文件或文件夹）/搜索；空状态、拖拽导入、文件详情与 wiki 预览。
- 导入文件/文件夹后自动触发一轮加工（有模型时），不需要手动点「整理」；
  加工中再导入会置 pending，当前轮结束后补跑。
- `kb_reprocess_source`：删除某文件的旧 wiki 页并在后台重新解析（修复占位页/旧结果）。
- 设置页新增「知识库」分区：启用开关、自动整理间隔、加工模型（默认引擎 + 获取上游）、并发。
- `src/types/knowledge.ts`：DTO 与命令入参。
- `src/services/knowledgeService.ts`：`invoke` 封装 + `isTauri` 降级 mock。
- `src/stores/knowledge.ts`：库/目录/状态/设置/加工态。

## 9. 关键取舍

1. **不移植 raws chmod 锁**：Windows 无效。改为 MCP 写入白名单 + 加工提示词约束；
   原始文件只由用户/UI 导入。
2. **1:1 忠实转写**：保留 open-vetta 的约定，但在加工指南里明确「大文件分段读取，
   wiki 页允许长页」；不引入摘要压缩，避免丢信息。
3. **无向量**：标签 + 目录 + grep 足够 P0；FTS5 留给「上传文档检索」任务。
4. **整页 upsert**：与 open-vetta 一致，实现简单、行为可预测。
5. **孤儿复判**：agent 在下一轮拿到孤儿清单，可合并/改链接；失败也不阻塞删除。

## 10. 风险与回滚

- 无头 ACP 会话若引擎不支持 `mcpServers`，加工会失败 → 失败计数隔离，不影响主流程。
- 加工会话可能长时间占用模型额度 → 并发 3 + 批次上限 + 可关闭轮询。
- YAML 解析异常 → 坏页被排除并上报，不阻塞整库；用户可手动修复或清空 wiki。
- 回滚：删除 `knowledge` 模块与命令注册即可，无数据迁移（纯文件目录）。
