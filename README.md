# 牛牛 AI 连接器 · macOS 构建

本仓库保存牛牛 AI 连接器 0.8.4 的 macOS 构建输入，基于 MIT 许可的 SuperGPT Connect 和 CC Switch。应用默认站点为 https://api.niuniuai3.cn 。

本次源码包包含 macOS 构建和测试所需的前端、Rust 源码、图标、依赖锁定文件及许可。部分 Windows 专用文件未包含在内。

源码文件 niuniu-ai-connect-source-0.8.4.zip

SHA-256 6ba4c023297b8dbbef5eb0fc19fa498f1d0c349ee85768cf29647237d786e79f

在 Actions 中手动运行 Niuniu AI macOS package，选择 universal。工作流校验源码后，在 Intel Mac 上运行 Codex 桌面版安装测试、构建通用包、校验两种架构及签名，并在另一台 Intel Mac 上验证同一份通用包。此分支不包含 Apple 芯片上的原生启动测试。构建完成后仅保存产物和验证记录，需另行发布。

本版本采用 ad-hoc 签名，未经 Apple Developer ID 签名或公证。
