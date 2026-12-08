# 鎵ц璁″垝锛氱煡璇嗗簱锛圠LM Wiki锛?
## 0. 鍑嗗

- [x] `git checkout -b feat/knowledge-base`
- [x] `src-tauri/Cargo.toml` 澧炲姞 `yaml-rust2`锛坒rontmatter 瑙ｆ瀽/搴忓垪鍖栵級銆?- [x] `src-tauri/src/lib.rs` 娉ㄥ唽 `mod knowledge;` 涓庡懡浠ゃ€?- [x] `src-tauri/Cargo.toml` 澧炲姞 `[[bin]] lightr-kb-mcp`銆?
## 1. 棰嗗煙灞傦紙`src-tauri/src/knowledge/domain.rs`锛?
- [x] `WikiFrontmatter` + 10 瀛楁椤哄簭甯搁噺 + 鏍￠獙/搴忓垪鍖?瑙ｆ瀽銆?- [x] `RawFile` / `Manifest` / `ManifestEntry` / `TagsIndex` / `FailureEntry` / `FailuresRecord`銆?- [x] `diff_rews`锛氫簲瓒熷尮閰嶏紱`plan_orphans`銆?- [x] `resolve_upsert` + `normalize_tags`锛坱rim/lower/鎶樺彔绌烘牸/鍘婚噸锛夈€?- [x] `rebuild_manifest` / `rebuild_tags_index` / `build_index_map`銆?- [x] `filter_by_tags`锛坅ll/any/none锛夈€?- [x] `reconcile_failures` / `quarantined_paths` / `apply_quarantine`銆?- [x] 鍗曟祴锛歞iff 鍥涙€?+ 瀛ゅ効 n+1锛泆psert 涓夌鍒嗘敮锛沠rontmatter 灏侀棴 schema锛?      tag 浜ゅ苟琛ワ紱index map 鎺掗櫎瀛ゅ効锛涘け璐ヨ鏁颁笌瑙ｅ皝銆?
楠岃瘉锛歚cargo test knowledge::domain`

## 2. 瀛樺偍灞傦紙`store.rs`锛?
- [x] `knowledge_root()` / `raws_dir` / `wiki_dir` / `indexes_dir` / 缂撳瓨璺緞銆?- [x] `ensure_dirs`銆乣walk_files`銆乣scan_raws`锛坰ha256 + size锛夈€乣scan_wiki_pages`銆?- [x] `write_wiki_page` / `delete_wiki_page` / `prune_empty_wiki_dirs`銆?- [x] `read/write manifest|tags|failures`锛坄storage::atomic_write`锛夈€?- [x] `write_index_map`銆?- [x] 鍗曟祴锛氫复鏃剁洰褰?round-trip銆佹壂鎻忓拷鐣ラ殣钘忕洰褰曘€佽矾寰勮秺鐣屾嫆缁濄€?
## 3. 鍐欏叆鍣紙`writer.rs`锛?
- [x] `KnowledgePageWriter`锛氬惎鍔ㄦ椂鎵弿 wiki 寤哄唴瀛樼储寮曪紙byId / bySource / pathToId锛夈€?- [x] 鍏ㄥ眬 `Mutex` 涓茶鎻愪氦锛涜矾寰勫啿绐佸姞 id 鍓嶇紑鍚庣紑锛涚Щ鍔ㄦ棫椤垫椂鍒犻櫎鏃ф枃浠躲€?- [x] `write_page(root, req)` 渚挎嵎鍑芥暟銆?- [x] 鍗曟祴锛歝reate / update by id / update by source / path 鍐茬獊 / movedFrom銆?
## 4. 鎽勫叆锛坄ingest.rs`锛?
- [x] `prepare_round`锛歴can 鈫?diff 鈫?moved 鍏冩暟鎹洿鏂?鈫?deleted 鏍囧鍎?鈫?闅旂杩囨护銆?- [x] `plan_batches`锛氭寜 source_path 鎺掑簭锛?0 鏂囦欢 / 8MB 瑁呯銆?- [x] `finalize_round`锛氬垹闄や笂涓€杞鍎?+ prune + `rebuild_all_caches`銆?- [x] `reconcile_round_failures`銆?- [x] `build_processing_prompt`锛堢粷瀵硅矾寰?+ source/hash + changed 鐨?id锛夈€?- [x] 鍗曟祴锛歱repare鈫抐inalize 鍏ㄦ祦绋嬶紙鐢ㄥ亣 wiki 椤垫ā鎷?agent 鍐欏叆锛夈€?
## 5. 璁剧疆涓庤疆璇紙`settings.rs` / `poller.rs`锛?
- [x] `KnowledgeSettings { enabled, poll_interval_minutes, processing_model_key,
      agent_concurrency }`锛岄粯璁?`enabled=false, 5, None, 3`銆?- [x] 鍗曢锛氬悓涓€鏃跺埢鍙窇涓€杞紱`abort` 鏍囪銆?- [x] 瀹氭椂绾跨▼姣?30s 妫€鏌ユ槸鍚﹀埌鏈燂紱鍒版湡璋冪敤 `service::run_round`銆?- [x] `emit knowledge://processing` / `knowledge://changed`銆?
## 6. 鏃犲ご鍔犲伐锛坄service.rs` + `acp.rs`锛?
- [x] 浠?`run_automation_turn` 鎶藉嚭 `run_headless_turn`锛堟樉寮?mcpServers + 鍙€?run_id 鐧昏锛夈€?- [x] 鏂板 `acp::run_knowledge_turn`锛歚mcp_servers_for_knowledge`锛坅sk/browser/kb/鐢ㄦ埛 MCP锛夈€?- [x] `service::run_round`锛歱repare 鈫?batches 鈫?骞跺彂 gate 鈫?姣忔壒 turn 鈫?finalize銆?- [x] 鍔犲伐 prompt 娉ㄥ叆鍔犲伐鎸囧崡锛?:1銆佸彧璇?raws銆佸彧鐢?kb_write_page銆佹爣绛剧邯寰嬶級銆?- [x] 鍔犲伐妯″瀷鏈厤缃?鈫?璺宠繃鑷姩杞锛屼絾鎵嬪姩鎵弿杩斿洖 `no-model`銆?
## 7. MCP锛坄src/bin/lightr_kb_mcp.rs` + `knowledge/mcp.rs` + `companion_bridge.rs`锛?
- [x] 浼寸敓杩涚▼锛歩nitialize / tools/list / tools/call锛宻ocket 閫忎紶锛坰td-only锛夈€?- [x] `CompanionKind::Knowledge` + 宸ュ叿鍚嶈矾鐢便€?- [x] 涓昏繘绋?`knowledge::mcp::call_tool`锛氫笁涓伐鍏风殑瀹炵幇涓庨敊璇舰鐘躲€?- [x] `acp.rs` 娉ㄥ叆 `builtin_kb_server`锛堜粎鍔犲伐浼氳瘽锛夈€?- [x] 鍐掔儫锛氭墜宸ュ惎鍔ㄤ即鐢熻繘绋嬶紝鍙?initialize / tools/list銆?
## 8. 鍛戒护锛坄commands.rs`锛?
- [x] 瀹炵幇璁捐 搂7 鐨勫懡浠わ紱閿欒缁熶竴涓哄彲璇诲瓧绗︿覆銆?- [x] 鎵€鏈夊啓鍏ヨ蛋 `ensure_inside` / `is_safe_segment`銆?- [x] 娉ㄥ唽鍒?`lib.rs` `generate_handler!`銆?
## 9. 鍓嶇

- [x] `src/types/knowledge.ts`
- [x] `src/services/knowledgeService.ts`锛圱auri invoke + mock 闄嶇骇锛?- [x] `src/stores/knowledge.ts`
- [x] `src/views/knowledge/KnowledgeView.vue`锛堝簱鍒楄〃 / 鏂囦欢鏍?/ 鐘舵€?/ 璁剧疆 / 鎿嶄綔锛?- [x] 璺敱 `/knowledge` + `WorkspaceShell` 渚ф爮鍏ュ彛銆?- [x] 鐩戝惉 `knowledge://changed` / `knowledge://processing`銆?
## 10. 楠岃瘉

- [x] `cd src-tauri && cargo test knowledge`
- [x] `cd src-tauri && cargo check`
- [x] `pnpm build`锛坴ue-tsc + vite锛?- [x] 鎵嬪伐鍐掔儫锛氭柊寤哄簱 鈫?瀵煎叆鏂囦欢 鈫?绔嬪嵆鏁寸悊 鈫?妫€鏌?wiki/indexes/statuses銆?- [x] 鍥炲綊锛氫笉鍚敤鐭ヨ瘑搴撴椂锛屼細璇?鑷姩鍖栬涓轰笉鍙樸€?
## 鍥炴粴鐐?
- 棰嗗煙灞?+ 瀛樺偍灞傞€氳繃鍗曟祴鍚庡彲鐙珛鎻愪氦銆?- MCP 娉ㄥ叆澶辫触鏃讹紝鍛戒护涓?UI 浠嶅彲鐢紙鍙槸鏃犳硶鑷姩鍔犲伐锛夈€?- 鍒犻櫎 `mod knowledge` 涓庡懡浠ゆ敞鍐屽嵆鍙畬鍏ㄥ洖閫€銆?