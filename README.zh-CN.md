<div align="center">

# AgenticOS

### 面向 AI 编程智能体的通用桌面宿主 —— 一个窗口，任意模型，免费额度优先

[English](README.md) · **简体中文**

![Windows](https://img.shields.io/badge/Windows-x64-0078D4?logo=windows&logoColor=white)
![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon-000000?logo=apple&logoColor=white)
![内核](https://img.shields.io/badge/内核-DeepSeek%20·%20Codex%20·%20Gemini%20·%20OpenRouter%20·%20Ollama%20·%20更多-4D6BFE)
![Node](https://img.shields.io/badge/node-%E2%89%A522.19-3C873A?logo=node.js&logoColor=white)
[![MIT License](https://img.shields.io/badge/许可证-MIT-2EA44F)](LICENSE)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="new-2.42304.0/docs/images/session-dark.png">
  <img src="new-2.42304.0/docs/images/session.png" alt="AgenticOS 会话界面" width="100%">
</picture>

</div>

<br>

## 这是什么

AgenticOS 是一个桌面应用，把 Claude Desktop 的 **Code** 工作流——会话、输入框、对话记录、工具行、diff、面板、设置——放在一个**通用模型宿主**之上。界面是对 Claude Desktop 2.42304.0 的忠实复刻：组件从官方应用中切出，由一层轻量宿主驱动。背后是服务商无关的引擎：每个模型都是可插拔的内核，应用层不需要知道自己在和哪家服务商对话。

设计目标很直接：**窗口是自己的，引擎是自己的，默认路径零成本**——免费额度 API key 或纯本地模型。

- **界面与交互一致**：侧栏与会话栏、输入框与模型/推理强度菜单、对话区（加载行、工具行、diff）、任务清单与下一步框、Context 明细、设置、菜单与快捷键。
- **能力一致**：权限模式与审批卡、计划、侧边对话、定时任务、多阶段动态工作流、终端、预览、文件与改动面板、MCP、Skills、插件、Hooks。
- **模型与 key 都由你定**：内置 DeepSeek Harness，也支持 Codex、Kimi、Qwen、MiniMax、Gemini、OpenCode、ZCode、MiMo、OpenRouter、Groq、Mistral、Cerebras、Ollama / LM Studio，或任何 OpenAI 兼容接口。每个模型可单独设置显示名、上下文窗口和图片输入。
- **不需要 Claude 账号**：直接向服务商付费，免费额度下也可以零成本使用。设置与记录都留在本机。

## 架构

```
┌──────────────────────────────┐
│  app/  (Electron + React)    │   窗口、面板、对话区、设置
│  - src/generated/            │   官方组件，由生成器切出
│  - electron/                 │   主进程、preload、IPC、内核注册表
└──────────────┬───────────────┘
               │  桥接协议（stdio / JSON 事件）
┌──────────────▼───────────────┐
│  harness/  (Node ESM)        │   服务商无关的引擎
│  - packages/*-bridge         │   DeepSeek、Codex、ACP（Kimi/Qwen/…）、OpenCode
│  - packages/*-app            │   会话循环、工具、权限、用量
└──────────────┬───────────────┘
               │  HTTPS / 本地套接字
┌──────────────▼───────────────┐
│  模型服务商                   │   免费额度、付费 key、本地服务
└──────────────────────────────┘
```

应用层刻意保持"简单"：只渲染状态、转发意图。服务商逻辑——鉴权、端点、模型目录、特殊行为、限流——都在 `harness/` 的适配器里。新增一家服务商只需新增适配器和目录项，不需要改应用。

## 技术栈

| 层 | 技术 |
|---|---|
| 桌面外壳 | Electron（主进程 `electron/main.cjs`） |
| 界面 | React 19、ProseMirror、xterm.js、Shiki、Phosphor 图标、KaTeX |
| 构建 | Vite、electron-packager、自定义生成器（`app/scripts/extract-*.mjs`） |
| 引擎 | Node.js ESM 宿主包（`@code-desktop/*`） |
| 协议 | OpenAI 兼容 HTTP、Anthropic Messages、Gemini 原生、ACP、Codex app-server、OpenCode serve |
| 测试 | `node --test`（app 与 harness 两套） |
| 语言 | 以 JavaScript / JSX（ESM）为主；`new-2.42304.0/scripts/` 含 Python 辅助脚本 |

## 目录结构

| 路径 | 内容 |
|---|---|
| `new-2.42304.0/` | 当前源码树（新界面，复刻自 Claude Desktop 2.42304.0）。 |
| `new-2.42304.0/app/` | Electron + React 应用。 |
| `new-2.42304.0/harness/` | 服务商无关的引擎与适配器。 |
| `poc/opencode/` | OpenCode 集成的探针脚本与证据。 |
| `SPEC.md` | 逐功能规格，每个功能对应一个测试。 |
| `features.md` | 产品意图：自有引擎与窗口，跑在免费额度上。 |
| `Difference.md` | 规格与当前实现的差距分析。 |
| `REVERSE.md` | 已验证的架构图、IPC/内核清单与路线记录。 |
| `AUDIT.md` | 基于证据的审计：环境、构建、服务商架构与功能对等。 |
| `OpenCode-Integration.md` | OpenCode 后端的调研与接入方案。 |
| `NOTICE.md` | 第三方归属声明。 |

## 环境要求

- **Node.js 22.19 或更新版本**（本仓库在 Node 26 上验证）。
- **Windows 10/11 x64** 或 **Apple 芯片的 macOS**。
- 至少一个服务商的 API key，**或**一个本地 OpenAI 兼容服务（Ollama / LM Studio）实现零 key 使用。

## 安装与开发

所有命令都在版本文件夹内执行：

```bash
git clone https://github.com/patil-shubham-dev/AgenticOS.git
cd AgenticOS/new-2.42304.0

# 引擎
cd harness && npm ci

# 应用
cd ../app && npm ci

# 开发模式运行
npm run dev

# 构建渲染层
npm run build

# 用构建产物启动 Electron
npm start
```

> `npm run build` 会先运行 `prepare:ui`，它需要用于切出界面的 `reference/` 资源（字体、图标）。这些资源是**有意不提交**的（体积大）；参见 `new-2.42304.0/docs/windows.md` 与 `AUDIT.md`。`public/` 资源就位后，`npx vite build` 可以正常工作。

测试：

```bash
cd new-2.42304.0/harness && npm test
cd new-2.42304.0/app && npm test
```

打包（Windows / macOS）在 `app/` 内运行 `npm run package:win` 或 `npm run package`，同样需要 reference 资源。

## 配置

- **服务商与模型**在 **设置 › 模型** 中配置。可以连接官方 API key、OpenAI 兼容的 base URL + key，或无需 key 的本地服务。
- **Key** 只存本机（服务商 key 使用 Electron `safeStorage`；任何 key 都不会写入仓库）。定义在 `providers.json`，key 存在操作系统保护存储中。
- **用户数据**保留在本机：
  - Windows：`%APPDATA%\AgenticOS\`（DeepSeek 会话数据在 `~/.dsh/`）。
  - macOS：`~/Library/Application Support/AgenticOS/`。
- 只有对话内容会发送给你选择的服务商。没有遥测，没有许可证服务器。

## 使用

1. 启动应用，打开 **设置 › 模型**。
2. 选择一个内核——想零成本，就选免费额度预设，或指向本地 Ollama / LM Studio。
3. 新建会话，描述任务，按提示审批工具操作。
4. 用模型菜单按回合切换模型或推理强度；用侧边对话处理临时问题，用「更改」面板查看 diff。

## 已实现功能

当前源码树中已落地并经过验证：

- 完整的 Claude Desktop Code 界面：侧栏、会话栏、输入框、环境栏、对话区、工具行、diff、任务清单、下一步框、Context 明细。
- 权限模式与审批卡；计划；侧边对话；定时任务；动态工作流；终端；预览；文件/改动面板；MCP；Skills；插件；Hooks。
- 多服务商引擎，含 DeepSeek Harness、Codex app-server、ACP 智能体（Kimi/Qwen 等）与 OpenCode 适配器。
- OpenAI 兼容预设，包括免费额度服务商（OpenRouter、Gemini、Groq、Mistral、Cerebras）与零 key 本地预设（Ollama、LM Studio）。
- 每模型元数据：显示名、上下文窗口、图片输入、推理强度、工具调用风格。
- 服务商 key 落盘加密与日志/界面脱敏。
- Windows 支持：`win32-x64` 打包路径、路径分隔符修复、感知 Windows 的 shell 处理。

## 路线图

以下为计划中或进行中，**不**当作已完成：

- 原生 Anthropic Messages 与 Gemini 协议适配器（Gemini 目前走 OpenAI 兼容路径）。
- 回退路由：模型链（主 → 备 → 本地），在限流时降级而不是失败。
- 用量/限流计量：在触限前展示额度。
- 能力检测成熟化：更细粒度地隐藏模型不支持的界面能力。
- Windows 对等性收尾与 Windows 打包完整验证。
- SambaNova 预设及更多免费额度服务商。
- 针对 `AUDIT.md` §5.3 记录的缺口，扩大应用层测试覆盖。

## 测试现状

本项目如实公布自身基线，不宣称一次全绿：

- **harness 套件：** 847 个测试——771 通过，70 失败（环境类：Windows 符号链接、POSIX 信号、缺少外部 CLI），6 跳过。
- **app 套件：** 5,963 个测试——4,978 通过，908 失败（主要来自缺失的 `reference/` + `vendor/` 输入和 Windows 测试路径问题，而非产品逻辑），13 取消，64 跳过；约 63 分钟。

完整分类见 `AUDIT.md` §5.3。

## 文档

- [`SPEC.md`](SPEC.md) —— 功能规格与构建计划。
- [`features.md`](features.md) —— 产品意图与免费额度策略。
- [`Difference.md`](Difference.md) —— 规格与实现的差距分析。
- [`REVERSE.md`](REVERSE.md) —— 已验证的架构与集成图。
- [`AUDIT.md`](AUDIT.md) —— 环境、构建与功能对等审计。
- [`OpenCode-Integration.md`](OpenCode-Integration.md) —— OpenCode 后端方案。
- [`NOTICE.md`](NOTICE.md) —— 第三方归属声明。

## 许可证与归属

以 [MIT 许可证](LICENSE) 发布。

本项目基于早前的工作继续开发，其 MIT 许可证与归属均已保留。本项目是独立客户端，**与 Anthropic 无关联、未获其认可或赞助**。“Claude” 是 Anthropic 的商标，这里仅用于描述所复刻的界面。第三方组件及其许可证记录在 [`NOTICE.md`](NOTICE.md)。
