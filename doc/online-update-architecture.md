# Lightr 桌面端在线更新技术说明

适用版本为 [v0.1.6](https://github.com/W-Lightr/lightr-vibe/releases/tag/v0.1.6)，源码提交 `1bfc917`。本文解释客户端、发布流水线和下载源之间的关系。配置密钥和日常发版请参阅 [GitHub 发布指南](github-updater.md)。

## 1. 先看结论

Lightr 使用 Vue 3 展示更新界面，Rust 管理更新状态，Tauri 2 Updater 下载、验签和安装。GitHub Actions 构建并签名，GitHub Releases 托管更新清单和完整安装包。当前方案无需常驻更新服务器。

构建、检查和下载可以分别部署。若主要需求是改善下载体验，建议保留现有构建和签名流程，把清单与安装包放到自有域名下的对象存储和 CDN。只有需要分批推送、企业授权或按渠道分发时，才值得增加动态更新接口。

**兼容性限制**：0.1.5 没有真实更新器，需要手动安装一次。0.1.6 只认当前 GitHub 仓库的地址，迁移时需要先通过原渠道发一个过渡版本。仅在服务器上修改清单里的下载地址会被现有客户端拒绝。

## 2. 一次更新如何完成

```mermaid
sequenceDiagram
    participant U as 用户
    participant V as 主窗口或设置窗口
    participant R as Rust 与 Tauri Updater
    participant G as GitHub Releases
    participant W as 所有应用窗口
    V->>R: 启动或手动检查 update_check
    R->>G: GET latest.json
    G-->>R: 版本、日志、平台包地址和签名
    R->>R: 匹配安装格式，比较版本，检查地址
    alt 有适用的新正式版
        R-->>V: available
        U->>V: 确认下载
        V->>R: update_download
        R->>G: GET 指定版本的安装包
        R-->>V: update-status 下载进度
        R->>R: 验证包签名和签名绑定的版本
        alt 验签通过
            R-->>V: ready
            U->>V: 安装并重启
            V->>W: update-preflight
            W-->>V: update-vote
            alt 全部窗口允许且未新增窗口
                V->>R: update_install
                R->>R: 安装并重启
            else 未保存、忙碌、超时或新增窗口
                V-->>U: 暂停安装，处理后可重试
            end
        else 下载或验签失败
            R-->>V: error，丢弃更新包
        end
    else 无新版本或检查失败
        R-->>V: latest 或 error，启动时不弹窗
    end
```

图中下载和安装适用于支持应用内更新的安装格式。DEB 和 RPM 用户在发现新版本后打开发布页自行安装。用户可以暂缓下载，下载后也可以稍后再安装。

### 代码入口

| 模块 | 实现职责 |
| --- | --- |
| [App.vue](../src/App.vue) | 主窗口挂载启动检查，各窗口注册重启检查，主窗口检查未保存的代码标签页 |
| [AboutView.vue](../src/views/settings/components/AboutView.vue)、[UpdatePanel.vue](../src/components/UpdatePanel.vue) | 关于页和启动弹窗共用界面，展示版本、日志、进度和重试操作 |
| [updateService.ts](../src/services/updateService.ts)、[restartVotes.ts](../src/utils/restartVotes.ts) | 调用 Rust 命令，订阅进度，收集各窗口的重启许可 |
| [useRestartGuard.ts](../src/composables/useRestartGuard.ts) | Office 和 Git 差异窗口注册未保存或忙碌检查 |
| [lib.rs](../src-tauri/src/lib.rs)、[updater.rs](../src-tauri/src/updater.rs) | 注册插件、共享状态和命令，选择目标、验证地址、下载并安装 |
| [tauri.conf.json](../src-tauri/tauri.conf.json) | 清单地址、签名版本要求和 Windows 安装模式 |
| [release.yml](../.github/workflows/release.yml)、[updater-release.mjs](../scripts/updater-release.mjs) | 构建时注入公钥，生成清单，验证产物并发布 |

### 状态与命令

主窗口和设置窗口共享一个进程内的更新事务。前端先监听 `update-status`，再发起检查或获取快照。只有 `main` 和 `settings-window` 可以调用以下命令。命令均无参数，前端不能指定安装包路径、下载地址或公钥。

| 命令 | 行为 |
| --- | --- |
| `update_status` | 返回当前快照，设置窗口重新打开后能看到已有进度 |
| `update_check` | 从 `checking` 进入 `latest`、`available` 或 `error`。检查、下载、就绪或安装期间重复检查复用状态 |
| `update_download` | 仅从支持自动安装的 `available` 开始。下载及验签成功进入 `ready` |
| `update_defer` | 在可用、就绪或错误状态清空事务，回到 `idle`。隐藏正在下载的弹窗不会取消下载 |
| `update_install` | 仅从 `ready` 取出已验证的字节，进入 `installing`。安装失败进入 `error` |

检查超时 20 秒，下载超时 30 分钟，进度事件间隔约 150 毫秒。服务端未给出总长度时显示已下载容量。当前使用全量包，已验证数据保存在进程内存中，退出后需要重新下载。没有实现差分更新、断点续传或自动降级。

重启前，前端列出窗口并广播带唯一请求 ID 的检查事件。遇到拒绝、4 秒内未收齐答复或发现新窗口会中止安装。同意重启的窗口暂时禁止交互，操作结束时解锁，并设有 15 秒兜底。该机制不负责自动保存或恢复文档，新增编辑器也要注册检查。

## 3. 更新清单和平台选择

客户端读取 [最新正式版清单](https://github.com/W-Lightr/lightr-vibe/releases/latest/download/latest.json)。排查历史版本时使用 [v0.1.6 固定清单](https://github.com/W-Lightr/lightr-vibe/releases/download/v0.1.6/latest.json)，避免后续发布改变结果。

以下节选保留真实版本、时间和 Windows 下载地址，日志和签名已简写，不能直接用于发布。

```json
{
  "version": "0.1.6",
  "notes": "本次发布说明",
  "pub_date": "2026-12-22T10:01:53.738Z",
  "platforms": {
    "windows-x86_64-nsis": {
      "url": "https://github.com/W-Lightr/lightr-vibe/releases/download/v0.1.6/windows-x86_64-lightr-vibe_0.1.6_x64-setup.exe",
      "signature": "对应 .sig 文件的完整文本"
    }
  }
}
```

版本比较使用 SemVer 优先级，只接受更高的正式版本。例如 0.1.10 高于 0.1.6，0.1.6+build 和 0.2.0-beta.1 都不会触发升级。清单中的版本号不带 `v`，Git 标签带 `v`。

| 本机安装方式 | 清单键 | 更新产物 |
| --- | --- | --- |
| Windows x64 NSIS | `windows-x86_64-nsis` | `-setup.exe` |
| Windows x64 MSI | `windows-x86_64-msi` | `.msi` |
| macOS Intel | `darwin-x86_64-app` | `.app.tar.gz` |
| macOS Apple Silicon | `darwin-aarch64-app` | `.app.tar.gz` |
| Linux x64 AppImage | `linux-x86_64-appimage` | `.AppImage` |
| Linux x64 DEB / RPM | 复用 AppImage 条目读取新版信息 | 只提供发布页链接，不安装 AppImage |

Windows 两种格式分别匹配，因此四个平台共需五个签名包。无法识别安装格式时客户端明确提示使用正式安装版。无公钥的开发构建不能验证完整升级路径。

## 4. 发布和信任边界

1. 主分支的手动工作流检查版本和标签，按手填 `release_notes`、`releases/<tag>.md`、GitHub 自动生成的顺序选择草稿正文。空标签只构建测试包。正式构建通过额外配置启用 `createUpdaterArtifacts` 并注入 `TAURI_UPDATER_PUBLIC_KEY`。
2. 四个构建任务使用 GitHub Secrets 中的签名私钥及密码生成产物与签名。私钥不进入客户端。更新签名与 Windows 代码签名、macOS 签名和公证分别管理。
3. 汇总脚本为每个清单键查找唯一文件，验证签名和签名中绑定的版本，再将签名文本写入清单。上传后核对资产状态和大小，通过后才将草稿公开为 Latest，或按配置保留草稿。
4. 客户端要求下载 URL 以固定仓库和目标版本路径开头。插件使用内置公钥验签，`requireSignedVersion: true` 要求签名中的版本与清单一致。清单正文和更新日志没有独立签名，仍须保护发布权限、HTTPS 和存储写权限。

**v0.1.6 的实际发布路径**：该版本已预建标签，因此使用独立的 `release/v0.1.6` 分支固定检出 `1bfc917`。[Windows 和 Linux 构建](https://github.com/W-Lightr/lightr-vibe/actions/runs/51013433142)完成后，因运行器排队问题改用 [Intel 运行器构建两种 macOS 包](https://github.com/W-Lightr/lightr-vibe/actions/runs/51016703122)，最终由 [Linux 验签和发布任务](https://github.com/W-Lightr/lightr-vibe/actions/runs/51028479653) 汇总。该分支固定了版本和运行编号，不能直接用于下一版。主分支仍通过手动工作流发布，提前推送同名标签会被拒绝。

## 5. 不依赖 GitHub Releases 的方案

[Tauri Updater 官方文档](https://v2.tauri.app/plugin/updater/)支持静态 JSON 和动态更新服务两种方式。部署时可分开选择清单服务、文件存储和构建平台。

| 方案 | 适用场景 | 主要改动和成本 |
| --- | --- | --- |
| 对象存储 + CDN，例如阿里云 OSS、腾讯云 COS、S3 或 R2 | 面向公众，按地区改善下载速度 | 保留静态清单，增加上传、缓存和流量监控。需要承担存储、请求与流量费用 |
| HTTPS 静态站点，例如 Nginx | 小规模或已有服务器 | 直接托管清单和版本目录。自行负责带宽、证书、可用性和备份 |
| 企业内网文件服务，例如内网 Nginx 或 MinIO | 企业设备不允许访问外网 | 内网托管签名包和清单，客户端须能解析域名并信任证书。可在内网 CI 完成构建 |
| 动态更新 API + 对象存储 | 分批发布、区分渠道、按授权下载 | 服务端决定返回哪个版本，需维护接口、鉴权、发布规则和故障监控 |
| 企业软件分发或系统软件源 | 由管理员统一维护终端，尤其 DEB/RPM | 安装交给设备管理系统或包管理器，客户端避免与它重复升级 |

### 推荐方案 A：自有域名 + 静态清单

下面的域名仅作示例。若已有阿里云基础设施，可从 OSS 和 CDN 开始。GitHub Actions 或 Codeup 配套的流水线都可以承担构建，客户端只需访问自己的更新域名。

```text
https://updates.example.com/stable/latest.json
https://downloads.example.com/releases/v0.1.7/windows-x86_64-...-setup.exe
https://downloads.example.com/releases/v0.1.7/darwin-aarch64-....app.tar.gz
```

安装包采用不可变版本路径，允许长缓存。清单采用短缓存或每次重新验证。发布时先上传全部包和签名，验证从用户网络可下载，再一次性替换清单。回退时恢复上一份清单可以阻止继续推送问题版本，已经升级的客户端仍需更高版本的修复包。

### 方案 B：动态更新服务

例如客户端请求 `GET /updates/stable/windows-x86_64-nsis/0.1.6`，服务端按安装格式、版本与发布规则作出决定。没有适用更新时返回 HTTP 204，有更新时返回 HTTP 200 和包含 `version`、`url`、`signature`、`notes`、`pub_date` 的 JSON。包仍由对象存储或 CDN 提供。

本项目使用自定义目标键，必须保留 NSIS 与 MSI 的差异。若采用带时效的下载链接，应考虑用户在提示出现很久之后才确认下载，必要时重新获取同版本的链接。不要把长期存储访问密钥写入桌面端。动态服务是可选扩展，当前版本尚未实现。

## 6. 现有用户如何迁移

| 修改位置 | 需要做什么 |
| --- | --- |
| `src-tauri/tauri.conf.json` | 将检查地址改为受控 HTTPS 域名，保留公钥和版本绑定策略 |
| `src-tauri/src/updater.rs` | 调整固定 GitHub 前缀校验，精确检查允许的协议、主机和版本路径，保留目标匹配与验签 |
| `scripts/updater-release.mjs` | 为新渠道生成独立清单，引用新下载域名。旧清单继续使用 GitHub URL |
| `.github/workflows/release.yml` 或替代 CI | 向两个渠道分发相同的已签名文件，分别验证资产后再切换各自的清单 |
| `src/components/UpdatePanel.vue` | 更新日志入口和 DEB/RPM 手动下载链接，避免继续依赖 GitHub |

建议用下一个正式版作为过渡版本，例如 0.1.7。以下步骤是迁移建议，未修改当前生产配置。

1. 保持原签名密钥。新客户端接入自有域名，同时为 0.1.6 保留原 GitHub 清单和 GitHub 安装包。
2. 在 GitHub 和新站点发布同一批签名产物。先验证 0.1.6 能从 GitHub 升到过渡版，再验证过渡版能从新域名发现下一版。
3. 给长期离线用户保留原渠道入口。若旧客户端完全无法访问 GitHub，提供可直接下载安装的过渡版。
4. 需要完全脱离 GitHub 时，再将构建任务和发布凭据迁到其他 CI。迁移密钥时通过受控的密钥管理系统操作。

## 7. 验证与故障定位

```sh
node --test tests/updaterRelease.test.mjs tests/updateRestart.test.mjs
cargo test --manifest-path src-tauri/Cargo.toml updater::
pnpm build
```

| 现象 | 优先检查 |
| --- | --- |
| 启动没有提示 | 打开「设置 → 关于」手动检查。自动检查失败不会弹窗 |
| 已发布但客户端看不到新版 | 从用户网络读取清单，比较版本、Latest 指向、缓存、目标键和安装格式 |
| 检查成功但下载失败 | 检查版本化 URL、跳转后资源是否可访问、网络代理和超时 |
| 签名校验失败 | 对照发布公钥、实际安装包、对应签名和签名绑定版本。不要关闭验签 |
| 安装被阻止 | 检查未保存编辑、忙碌的 Office 或 Git 窗口、无响应窗口以及磁盘和权限 |

v0.1.6 已核实公开清单、五个安装包的 HTTP 可访问性及发布侧验签。真实端到端升级需用两个带同一信任公钥的签名版本逐平台测试，并核对重启后的版本、用户数据和未保存工作的保护行为。
