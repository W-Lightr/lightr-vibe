# GitHub 在线更新发布

[Release 工作流](../.github/workflows/release.yml) 面向 `W-Lightr/lightr-vibe` 的公开正式版。客户端从 [latest.json](https://github.com/W-Lightr/lightr-vibe/releases/latest/download/latest.json) 读取版本、日志和签名。0.1.5 用户须手动安装首个携带更新公钥的正式版。

## 一次性配置

1. 首次发布前在可信设备上按 [Tauri 签名指南](https://v2.tauri.app/plugin/updater/) 生成密钥，设置密码并在仓库外安全备份。已有密钥时请沿用原密钥，换钥会影响已安装的客户端。PowerShell 请使用 `$HOME`，避免将 `~` 当作仓库内的目录名。

   ```powershell
   New-Item -ItemType Directory -Force -Path "$HOME/.tauri" | Out-Null
   pnpm tauri signer generate -w "$HOME/.tauri/lightr-vibe.key"
   ```
2. 在 GitHub 仓库 Settings → Secrets and variables → Actions 中配置以下值。不要把私钥写入仓库、构建产物或前端配置。仅在经过审核的可信提交上运行带密钥的发布。

   | 类型 | 名称 | 内容 |
   | --- | --- | --- |
   | Variable | `TAURI_UPDATER_PUBLIC_KEY` | 公钥文件的完整 Base64 文本 |
   | Secret | `TAURI_SIGNING_PRIVATE_KEY` | 私钥文件内容 |
   | Secret | `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 私钥密码 |

   更新签名和 macOS 代码签名/公证分别配置。

## 每次发布

1. 将 `src-tauri/tauri.conf.json`、Cargo 和前端版本同步到更高的正式版。在仓库根运行 `node --test tests/updaterRelease.test.mjs`。
2. Actions → Release → Run workflow。留空 `release_tag` 仅构建测试包，不注入更新签名密钥。正式发布输入全新标签（如 `v0.1.6`）。不要提前创建标签。首次建议勾选 `draft` 保留草稿，待人工验证后再发布。
3. 工作流创建草稿并生成日志。四个构建作业生成五套更新包和签名（Windows NSIS/MSI、macOS 两种架构、Linux AppImage）。汇总作业在上传前使用 minisign 验签，上传后核对每个资产的大小。未勾选 `draft` 时，验证成功会自动发布。不要改名或替换已验证资产。修改草稿正文不会同步改写清单中的更新日志。
4. 在隔离的测试发布环境以两版签名包逐平台确认检查、下载、验签、重启和数据保留。DEB/RPM 应跳转发布页。发布后在未登录环境验证清单和安装包下载，确认清单版本及目标与发布一致。
5. 若校验失败，保留上个正式版，不手动公开失败草稿。检查日志，确认草稿未发布且无同名标签后再清理失败草稿并重试。若已发布错误版本，撤下问题版本，将上一可用版本恢复为 Latest，另发更高修复版，客户端不会自动降级。
