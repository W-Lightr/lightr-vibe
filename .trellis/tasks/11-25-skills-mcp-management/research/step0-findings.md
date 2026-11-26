# Step 0 Research：技能目录、ACP 形状与 Windows 链接

日期：2026-11-25

## 1. 引擎技能目录矩阵

| 引擎 | 目录 | 依据 | 结论 |
|---|---|---|---|
| Claude Code | `~/.claude/skills/<name>/SKILL.md` | 本机 `~/.claude/skills` 已存在且实际使用 Junction | 支持，链接可用 |
| OpenCode 1.19.0 | `~/.config/opencode/skills/<name>/SKILL.md`；兼容 `~/.claude/skills`、`~/.agents/skills` | OpenCode 官方 skills 文档；本机该目录已使用 Junction | 支持，链接可用 |
| Codex CLI 0.153.4 | `~/.codex/skills/<name>/SKILL.md`；项目级 `.codex/skills` | OpenAI Codex skills 文档；本机 `~/.codex/skills` 存在（含 `.system`） | 支持；junction 跟随未单独实测，按文件系统遍历预期透明 |
| Lightr Agent（goose） | `<goose_root>/config/skills`，`goose_root = ~/.lightr-vibe/lightr-vibe/engines/lightr` | `lightr_agent.rs::sync_skills` | 支持；当前为复制同步，改为链接优先 |

补充事实：

- OpenCode 技能 frontmatter 要求 `name` 与目录名一致、`description` 必填；未知字段忽略。我们的新建模板需满足该约束。
- OpenCode 单个技能目录内不再递归查找，`SKILL.md` 是识别标志。
- Codex 内置系统技能位于 `~/.codex/skills/.system`，同步时应跳过 `.system` 等隐藏/系统目录，避免误判为用户技能。
- Claude Code 与 OpenCode 的本机目录中已存在 Junction（`d----l`），证明两者能跟随 Windows 重解析点。

## 2. 本机目录现状

```
~/.claude/skills/       存在；codex-ppt / officecli / pandoc / pebrel-runtime / qiaomu-design-main 为 Junction
~/.config/opencode/skills/ 存在；qwen-mm-plugins-core 为 Junction
~/.codex/skills/        存在；包含 .system 与用户技能
~/.lightr-vibe/lightr-vibe/skills/  存在（源目录）
~/.lightr-vibe/lightr-vibe/engines/lightr/config/skills/  存在且为空（无旧复制残留）
```

## 3. Windows 链接实测

在临时目录执行：

- `New-Item -ItemType Junction` 创建成功，`Mode = d----l`，`LinkType = Junction`。
- 通过链接读取 `SKILL.md` 成功（read-through）。
- `[System.IO.Directory]::Delete(dst)` 删除链接后，源目录与 `SKILL.md` 保留，链接消失。

实现结论：

- 优先 `std::os::windows::fs::symlink_dir`；失败（权限/开发者模式）回退 `mktemp` 目录的 junction 创建。
- 删除链接使用 `remove_dir`（或 `Directory.Delete` 语义），绝不 `remove_dir_all` 源。
- Rust std 无 junction 创建 API，回退实现使用 `cmd /C mklink /J`，并设置 `CREATE_NO_WINDOW`。
- 识别链接：`symlink_metadata().file_type().is_symlink()` 对 symlink 有效；junction 需结合 `canonicalize` 与目标比对，或按注册表记录的「由本应用创建」集合判断。

## 4. ACP McpServer schema（v1 / v2 一致）

来源：本机 `@agentclientprotocol/sdk/schema/v1/schema.json` 与 `v2/schema.json`。

### stdio

```jsonc
{
  "name": "string",
  "command": "string",       // schema 描述为绝对路径，但适配器接受命令名（npx/uvx）
  "args": ["string"],        // required
  "env": [{ "name": "K", "value": "V" }]  // required
}
```

**注意：stdio 形状没有 `type` 字段。**

### http

```jsonc
{
  "type": "http",
  "name": "string",
  "url": "string",
  "headers": [{ "name": "K", "value": "V" }]  // required
}
```

### sse

```jsonc
{
  "type": "sse",
  "name": "string",
  "url": "string",
  "headers": [{ "name": "K", "value": "V" }]
}
```

### session/new

`NewSessionRequest` 字段：`cwd`、`additionalDirectories`、`mcpServers`、`systemPrompt`、`_meta`。

**没有 skills 字段**，确认技能无法协议注入。

### 能力约束

- schema 注明 http/sse 仅在 agent 的 `mcpCapabilities.http/sse` 为 true 时可用；stdio 所有 Agent 必须支持。
- 现有 `acp.rs` 只构造 client capabilities，未解析 agent capabilities。v1 不做按能力过滤，UI 提示传输类型支持风险；后续可扩展。

## 5. claude-agent-acp 的转换行为

本机 `@agentclientprotocol/claude-agent-acp/dist/mcp-servers.js`：

- `type === "http" || "sse"` → 保留 url/headers，headers 映射为对象。
- **没有 `type` 字段** → 视为 stdio，env 映射为对象。
- 有 `type: "stdio"` 的 server 不匹配上述分支，会被跳过。

结论：注入 stdio 时应**省略 `type`**。现有 `lightr-ask` 注入带 `"type": "stdio"`，依赖 SDK 反序列化剥离未知字段；新代码应显式省略，避免依赖该行为。

## 6. 结论

1. 四个引擎均支持 `SKILL.md` 目录发现，链接方案可行。
2. 链接实现以 symlink 优先、junction 回退；删除只删链接。
3. 技能源目录需排除隐藏目录与 `.system`。
4. MCP 注入按 ACP schema：stdio 无 `type`，http/sse 带 `type`，env/headers 为 `{name,value}` 数组。
5. `session/new` 无 skills 字段，维持「软链接即注入」的既定方案。

## 来源

- OpenCode skills 文档：https://opencode.ai/docs/skills/
- Codex skills 文档：https://developers.openai.com/codex/skills/create-skill
- Codex skills 发布说明：https://releases.sh/release/rel_WwYQ1LgDj_C7Yb8qhQC7l
- ACP schema（本机 SDK 副本）：`@agentclientprotocol/sdk/schema/v1/schema.json`、`schema/v2/schema.json`
