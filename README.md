# 牛牛 AI 连接器 · macOS 构建

本仓库保存牛牛 AI 连接器 0.8.3 的 macOS 构建输入，基于 MIT 许可的 SuperGPT Connect 和 CC Switch。应用默认站点为 https://api.niuniuai3.cn 。

本次源码包包含 macOS 构建和测试所需的前端、Rust 源码、图标、依赖锁定文件及许可。部分 Windows 专用文件未包含在内。

源码文件 niuniu-ai-connect-source-0.8.3.zip

SHA-256 a2418fb1d1bdd536c12010b0df56f465ff6cd37959472c91255555aff3f3e647

在 Actions 中手动运行 Niuniu AI macOS package，选择 universal。工作流校验源码后，在 Apple Silicon 和 Intel 上分别运行 Codex 桌面版安装测试，在 Apple Silicon 上构建通用包，再在 Intel 上检查同一份压缩包。构建完成后仅保存产物和验证记录，需另行发布。

本版本采用 ad-hoc 签名，未经 Apple Developer ID 签名或公证。
