<p align="center"><img src="public/niuniu.svg" alt="牛牛 AI 连接器" width="96"></p>

# 牛牛 AI 连接器

0.5.1 连接器使用牛牛官网账号登录。选择账号可用的渠道、Claude 或 Codex 客户端和模型后即可导入配置，需要撤回时可恢复导入前的配置。[牛牛 AI 官网](https://api.niuniuai3.cn)

Windows 和 macOS 共享 **0.5.1** 源码。实际可下载的发行版请以官网入口为准。牛牛 AI 基于 SuperGPT Connect 的固定提交 `65c260eb1093341f44f9fbb2dc01fbb53cd72140` 独立维护连接器，并保留上游 MIT 版权及第三方许可。[上游项目](https://github.com/superpilot69/supergpt-connect)

## 下载与使用

| 系统 | 下载与状态 | 打开方式 |
| --- | --- | --- |
| Windows 10 / 11 · x64 | [含 Codex 终端的免安装 ZIP · 约 192 MiB](https://api.niuniuai3.cn/guide/downloads/Niuniu-AI-Connect-0.5.1-Windows-x64-portable.zip) | 全部解压，双击 `Niuniu AI Connect.exe` |
| macOS 12+ · Apple Silicon / Intel | [官网 macOS 通用 ZIP 下载入口](https://api.niuniuai3.cn/guide/#connector) | 解压后将 `牛牛 AI 连接器.app` 拖入“应用程序”再打开 |

[网站下载入口与使用说明](https://api.niuniuai3.cn/guide/#connector) · [SHA-256 校验值](https://api.niuniuai3.cn/guide/downloads/SHA256SUMS.txt)

macOS 通用 ZIP 包含 `arm64` 与 `x86_64` 两种架构，0.5.1 中每种架构都有自己的 Codex CLI 0.174.0 和辅助程序。无需另外安装 Codex、Node.js 或 Rust。可选语音组件需要 macOS 14；连接器和文本终端的最低要求仍是 macOS 12。

### Windows 打开方式

将 Windows x64 压缩包完整解压，保持 `codex` 文件夹与 `Niuniu AI Connect.exe` 在同一目录，双击连接器。用牛牛官网邮箱和密码登录，选择渠道，再选「Codex → 内置终端」。选择模型并导入后，点击「打开 Codex 终端」，选择项目文件夹即可开始。下次打开连接器时可以直接从首页启动。

Windows 包附带 OpenAI 发布的 Codex CLI 0.174.0，随包保留 Apache-2.0 许可证、版权声明和辅助程序。Codex 的文件及命令审批继续由终端处理。[OpenAI Codex 发布记录](https://github.com/openai/codex/releases/tag/rust-v0.174.0)

连接器本身无需安装，无需管理员权限、Node.js 或 Rust。运行时需要系统的 Microsoft Edge WebView2 Runtime；缺少时从 [微软官网](https://developer.microsoft.com/microsoft-edge/webview2/) 安装 Evergreen Standalone Installer x64。此版本尚未进行 Windows 发布者代码签名。

运行验证与适用边界见 [本定制版验证记录](NIUNIU-VERIFICATION.md)。上游的 `VERIFICATION.md` 保留作来源资料，不等于本包的验证结果。与 ZIP 一同生成的 `SHA256SUMS.txt` 用于核对下载完整性，不是发布者签名。

### macOS 打开方式

解压 ZIP，将 `牛牛 AI 连接器.app` 拖入“应用程序”，打开后用官网账号登录。选择渠道和客户端，获取模型并导入。选择「内置 Codex 终端」后点击「打开 Codex 终端」，在系统文件夹选择器选中项目。终端使用连接器中同一份 Codex 配置，并保留 Codex 自身的命令审批。

此包的 ad-hoc 签名完整性检查通过，尚未进行 Apple Developer ID 签名与公证。若 macOS 阻止打开，请保留系统保护，并向客服提供提示原文，不要发送 Key 或配置备份。

0.5.1 的构建流程在 Mac 上用包内 Codex 对本地模拟网关测试导入和精确恢复，并在 Apple Silicon 与 Intel 上分别解压同一通用 ZIP、复核签名、启动连接器和 Codex。实际结果见该版本包内 `MACOS-VERIFICATION.json` 和对应 CI 的 `MACOS-SMOKE-*.json`；这些自动检查不等于人工 GUI 操作或真实渠道推理验收。[历史 0.1.0 启动记录](MACOS-ROUNDTRIP-VERIFICATION.json) 不适用于新包。

### 打开连接器后

1. 用官网邮箱和密码登录。勾选「保存密码」后，Windows 使用当前用户的 DPAPI 加密，Mac 使用当前用户的钥匙串；不勾选则不保留密码。「自动登录」会同时保存密码，下次启动时登录官网。开启两步验证后，按提示输入六位验证码。退出账号会关闭自动登录，在登录页可以清除已保存的账号和密码。
2. 选择渠道和客户端。Claude 渠道可选 Claude CLI 或 Claude Code Desktop。桌面入口用于 Claude 桌面应用的本地 Code 标签页。获取模型时，连接器优先使用该渠道已有的 Connect 密钥，其次复用有效的渠道密钥。只有该渠道尚无密钥时才会创建。[官网密钥管理](https://api.niuniuai3.cn/keys)
3. 点击「获取可用模型」，勾选需要的模型并指定默认模型，检查后导入。写入前会自动备份原配置。
4. 使用内置终端时点击「打开 Codex 终端」并选择项目文件夹。使用外部客户端时，完全退出后重新打开并新建会话。
5. 发送一条简短消息，核对回复和本站用量。获取模型和导入配置本身不等于已经验证实际推理请求。
6. 需要撤回时，点击「恢复原配置」，选择客户端并恢复，再重启目标客户端。仅删除连接器程序不会撤回配置。

## 配置与恢复

支持上游提供的 Claude 桌面版、Claude Code 终端版、Claude Code 的 VS Code 扩展，以及 Codex 桌面版与终端版的本地配置流程。实际可用模型与接口能力以当前 Key 所属渠道为准；只获取模型列表、写入配置并不等于已验证推理、图片、工具调用或联网搜索。

Windows 与 macOS 版本均只配置运行该连接器的本机用户环境。WSL、Remote SSH、自定义 VS Code Profile 有独立配置，需要在对应环境处理。配置引擎尊重 `CLAUDE_CONFIG_DIR`、`CODEX_HOME` 和支持范围内的 VS Code 配置目录。

本包不内置 API Key。Key 不进入站点列表或日志，导入时写入目标客户端所需的本地认证配置。写入前自动备份，保留支持范围内的 MCP、权限、hooks 和其他配置；重复导入保留第一次导入前的恢复点。

连接器恢复记录使用独立目录 `.niuniu-ai-connect`，Codex 模型目录为 `niuniu-models.json`，不使用原版连接器的恢复目录。恢复记录可能包含原始认证信息，请勿公开分享。删除连接器文件不会自动撤回已导入的客户端配置。

## 开发与构建

需要 Node.js 22+、pnpm 10.28.0 和 Rust。Windows 构建还需要 MSVC Build Tools 和 Windows SDK；macOS 构建需要 Mac 与 Xcode Command Line Tools。依赖版本由锁文件固定。

```powershell
pnpm install --frozen-lockfile
pnpm check
pnpm test:ui
cargo test --manifest-path src-tauri/Cargo.toml --no-default-features --locked
```

在 Windows 构建 x64 免安装包：

```powershell
pnpm build:windows
```

给已有 Windows x64 构建签名并打包时，先将公开受信任的代码签名证书配置到 Windows 个人证书库，并连接对应的硬件令牌或签名服务。`Thumbprint` 可以在证书的「详细信息 → 指纹」中找到。在 PowerShell 执行以下命令时，用该指纹替换占位文字。

```powershell
$env:NIUNIU_WINDOWS_CERT_THUMBPRINT = '<证书的 40 位十六进制指纹>'
pnpm package:windows:signed
```

默认读取当前用户的 `Personal (My)` 证书库。证书在本地计算机证书库时，将 `NIUNIU_WINDOWS_CERT_STORE` 设为 `LocalMachine`。脚本使用 Windows SDK 的 SignTool，默认向 DigiCert 申请 RFC 3161 时间戳。其他 RFC 3161 服务地址可通过 `NIUNIU_WINDOWS_TIMESTAMP_URL` 指定，自定义 SignTool 路径可通过 `NIUNIU_SIGNTOOL_PATH` 指定。

签名对象是 ZIP 内的 `Niuniu AI Connect.exe`。签名和时间戳均使用 SHA-256。脚本从最终 ZIP 解出 EXE，用 Windows Authenticode 策略验证签名链和时间戳，验证成功后才写入 `release/` 并更新 `SHA256SUMS.txt`。

在 Mac 构建同时包含 Apple Silicon 与 Intel 切片的通用包：

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
pnpm build:macos --target universal
```

产物位于 `release/`。Windows 打包脚本检查 x64 GUI 架构、版本、无需管理员权限的启动清单，以及无额外 VC++ / WebView2Loader DLL 依赖。Mac 打包脚本核对应用标识、版本、实际 Mach-O 架构、最低系统要求及 ad-hoc 签名完整性。两种 ZIP 均包含程序、中文使用说明、对应验证记录与开源许可；Mac 构建不会覆盖已发布的 Windows 校验文件。

测试必须使用虚构密钥和隔离目录。调试版本可通过 `NIUNIU_AI_CONNECT_TEST_HOME` 指定绝对测试目录；该覆盖仅在 debug 构建生效。`pnpm dev:web` 只预览界面。真实客户端联调也应使用项目提供的本机模拟网关，避免覆盖日常客户端配置或发起付费请求。

## 来源与支持

- 本站：[api.niuniuai3.cn](https://api.niuniuai3.cn)
- 使用说明：[guide](https://api.niuniuai3.cn/guide/)
- 客服 QQ **2807694702**。请提供错误原文和操作步骤，勿发送密码、Key 或完整配置备份。
- 上游：[SuperGPT Connect](https://github.com/superpilot69/supergpt-connect)
- [MIT 许可](LICENSE)、[第三方许可](licenses/)、[代码来源](UPSTREAM.md)
