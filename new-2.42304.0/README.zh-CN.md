<div align="center">

# AgenticOS —— 源码树

### 新界面（复刻自 Claude Desktop 2.42304.0）

[English](README.md) · **简体中文** · [项目说明](../README.zh-CN.md)

[![MIT License](https://img.shields.io/badge/许可证-MIT-2EA44F)](../LICENSE)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/session-dark.png">
  <img src="docs/images/session.png" alt="AgenticOS" width="100%">
</picture>

</div>

<br>

本文件夹是 AgenticOS 的完整源码树，包含两部分：

- **`app/`** —— Electron + React 桌面应用。`app/src/generated/` 里的界面组件由
  `app/scripts/extract-*.mjs` 中的生成器从官方 Claude Desktop 2.42304.0 构建中切出，
  由 `app/electron/` 的轻量宿主驱动。
- **`harness/`** —— 服务商无关的引擎。每家服务商是一个适配器包；应用只通过稳定的
  桥接协议通信，不直接调用厂商 SDK。

产品概览、架构、路线图与许可证见[根目录说明](../README.zh-CN.md)。

## 环境要求

- Node.js 22.19 或更新版本
- Windows 10/11 x64 或 Apple 芯片的 macOS
- 某个服务商的 API key，或本地 OpenAI 兼容服务（Ollama / LM Studio）

## 安装与运行

```bash
cd harness && npm ci
cd ../app && npm ci
npm run dev          # 开发模式
npm run build        # 构建渲染层
npm start            # 用构建产物启动 Electron
npm test             # 应用测试
```

harness 测试：`cd harness && npm test`。

> `npm run build` 会运行 `prepare:ui`，它需要用于切出界面的 `reference/` 资源（字体、
> 图标）。这些资源有意不提交。参见 `docs/windows.md` 与 `../AUDIT.md`。

## 打包

- macOS：`npm run package`（Apple 芯片；输出到 `../releases/`）。
- Windows：`npm run package:win`。

打包需要 `reference/` 资源，且属于发布动作——不要在未说明的情况下运行。

## 配置与数据

- 在 **设置 › 模型** 中配置服务商。
- 服务商 key 使用 Electron `safeStorage` 保存；定义在 `providers.json`，其中不含 key。
- 用户数据保留在本机（Windows 为 `%APPDATA%\AgenticOS\`，macOS 为
  `~/Library/Application Support/AgenticOS/`）。

## 许可证与归属

[MIT](../LICENSE)。AgenticOS 与 Anthropic 无关联，也未获其认可。“Claude” 是
Anthropic 的商标，这里仅用于描述所复刻的界面。第三方声明见
[`../NOTICE.md`](../NOTICE.md)。
