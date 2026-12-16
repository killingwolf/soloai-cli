# SoloAI CLI

[![npm version](https://img.shields.io/npm/v/soloai-cli.svg)](https://www.npmjs.com/package/soloai-cli)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org)

个人优先的 AI 编程 Harness CLI — 统一管理你的 Skills、Rules、Agents、MCP、环境变量、个人记忆与本地工作流，一键同步到所有 AI 编程工具，并无缝只读兼容公司 TeamAI 仓库。

[English](./README.md)

## 安装

```bash
npm install -g soloai-cli
```

或者直接通过 `npx` 运行：

```bash
npx soloai-cli --help
```

需要 **Node.js >= 20**。

## 核心特性

- **跨工具配置统一同步**：维护一份个人配置库（`~/.soloai/repo` 或个人 Git 仓库），自动同步至 Claude Code、Codex、Cursor、CodeBuddy、WorkBuddy、OpenCode、Windsurf、Copilot、Gemini CLI 等工具。
- **双模式零摩擦使用**：
  - **纯本地目录模式**（默认）：`soloai init` 或 `soloai init --local [目录]`，无需任何 Git 远程仓库。
  - **个人 Git 直推模式**：`soloai init <owner/repo>`，`soloai push` 默认直接 commit 并 push 到默认分支，无需提 PR（如需 PR 可显式加 `--pr`）。
- **本地 Web 仪表盘与 Token 追踪**：`soloai dashboard` 本地查看会话监控、Token 消耗与成本、资源列表、工作流、评分器、基准测试与冲突处理面板。
- **个人记忆与跨工具会话迁移**：`soloai recall` / `soloai import` / `soloai codebase` 构建个人知识库；`soloai session` 跨工具迁移会话上下文。
- **完整本地工作流引擎与 Webhook**：本地/沙箱运行多步骤 Workflow、Scorer、Benchmark 与 Self-Improvement，完整保留 `json` / 飞书 (`feishu`) / 企业微信 (`wecom`) Webhook 通知。
- **无缝兼容公司 TeamAI 仓库 + 个人与团队冲突解决**：
  - 只读挂载公司 TeamAI 仓库：`soloai team add <repo-url> [--role <id>]`，或 `soloai team link-local` 自动识别已有 `~/.teamai/repo`。
  - 个人 `soloai push` 绝不会向公司仓库写入或创建 PR/成员注册。
  - 同名资源冲突默认策略为 **`ask`**（支持 `personal` / `team` / `both` 共存），决策按内容哈希持久化在 `~/.soloai/conflicts.yaml`；Hook 静默执行不阻塞，随时可通过 `soloai conflicts` 或 `soloai dashboard` 处理。

## 快速开始

```bash
# 方式 1：纯本地目录模式（无需 Git 仓库）
soloai init
soloai pull

# 方式 2：个人 Git 仓库模式（默认直推主分支，免 PR）
soloai init your-user/my-ai-dotfiles
soloai push --all

# 可选：只读挂载公司 TeamAI 仓库
soloai team add https://github.com/org/team-ai-repo --role dev
# 或直接只读关联本机已有的 ~/.teamai/repo
soloai team link-local

# 查看与处理个人 vs 团队资源冲突
soloai conflicts
soloai conflicts resolve
soloai conflicts policy ask   # ask (默认) | personal | team

# 打开本地 Dashboard
soloai dashboard
```

## 致谢

SoloAI CLI 基于开源项目 [Tencent/teamai-cli](https://github.com/Tencent/teamai-cli)（MIT 协议）演进重构，面向个人开发者优先体验并保持对公司 TeamAI 仓库的只读兼容。

## 开源协议

[MIT](./LICENSE) — Copyright (C) 2026 `killingwolver@gmail.com`。
