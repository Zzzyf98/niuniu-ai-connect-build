# 牛牛 AI 连接器 · macOS 构建

本仓库只用于构建牛牛 AI 连接器。应用默认站点：https://api.niuniuai3.cn

源码来自已审阅的 MIT 定制版，基于 SuperGPT Connect
65c260eb1093341f44f9fbb2dc01fbb53cd72140。完整源码和许可证位于
[公开源码 ZIP](https://api.niuniuai3.cn/guide/downloads/Niuniu-AI-Connect-0.1.0-macos-build-source.zip)；无客户数据、API Key、数据库或本机配置。

源码 ZIP SHA-256：`bad06be5b472e6ff163f72e2c629235f145f982d0af8da420abb7a72e49d6a56`

在 Actions 中手动运行 Niuniu AI macOS package，选择 universal。
工作流校验源码 SHA-256，在标准 macos-15 构建机测试并打包。
产物支持范围、签名状态和实际检查结果以包内 MACOS-VERIFICATION.json 为准。
本版本使用 ad-hoc 签名，没有 Apple Developer ID 签名或公证。
不自动发布，不使用付费大型构建机，不设置定时触发。

构建结果通过验证后才上传到客户下载页。构建日志仅使用虚构 Key 和本地模拟网关。
