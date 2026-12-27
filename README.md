<div align="center">

<img src="res/img/dsh-desktop.png" alt="DeepSeek Harness Desktop" width="110" />

# DeepSeek Harness Desktop

**DeepSeek Harness (`dsh`) 的桌面客户端，内置运行环境，解压即用**

内置 **Node.js 运行时 + `@deepseek-ai/dsh`**，无需另行安装 Node.js 或等待 npx 下载；支持 Linux ARM64 / Linux x64 / Windows x64。

本项目为第三方开源桌面客户端，**非 DeepSeek / dsh 官方出品**，与官方无关。

[![License](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Releases](https://img.shields.io/github/v/release/xunxun10/deepseek-harness-desktop)](https://github.com/xunxun10/deepseek-harness-desktop/releases)
[![Platform](https://img.shields.io/badge/platform-Linux%20ARM64%20%7C%20Linux%20x64%20%7C%20Windows%20x64-lightgrey.svg)](#打包)
[![Stars](https://img.shields.io/github/stars/xunxun10/deepseek-harness-desktop?style=social)](https://github.com/xunxun10/deepseek-harness-desktop/stargazers)

<p>
  <a href="#为什么选-deepseek-harness-desktop">为什么选</a> ·
  <a href="#功能">功能</a> ·
  <a href="#使用方式">使用方式</a> ·
  <a href="#开发">开发</a> ·
  <a href="#打包">打包</a> ·
  <a href="#数据与安全">数据与安全</a> ·
  <a href="#目录结构">目录结构</a> ·
  <a href="#常见问题">常见问题</a>
</p>

</div>

## 为什么选 DeepSeek Harness Desktop

- **适合谁**：想在桌面端直接使用 DeepSeek Harness，尤其是在 UOS / deepin ARM64 或 Windows 上不想折腾 Node.js 环境的用户。
- **解决什么**：把 Node.js 运行时、`dsh`、服务启停、健康检查、实时日志与内嵌 Web UI 打包成一个桌面应用，解压即用，无需命令行。
- **获取方式**：直接到 [Releases](https://github.com/xunxun10/deepseek-harness-desktop/releases) 下载对应平台压缩包；无发布包时可按下方步骤从源码构建。

## 功能

- 内置运行时(`vendor/`)：随应用分发 Node.js 与 `@deepseek-ai/dsh`，点击即用
- 服务管理：启动 / 停止 / 重启、端口占用预检、就绪健康检查
- 实时日志：dsh stdout/stderr 实时显示，保留最近 2000 行
- 内嵌 Web UI：`<webview>` 加载 `http://127.0.0.1:<port>`
- 设置：服务端口 / 工作目录 / 自动启动 / 就绪超时

<p align="center">
  <img src="res/img/demo.gif" alt="界面预览" width="800" />
</p>

上游仓库：[deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)

## 相对官方版本的补丁功能

在不修改 dsh 源码的前提下，通过桌面端注入补充以下能力（新内核已原生支持时自动跳过）：

- **旧内核 Web API 兼容**：为 Electron 33（Chromium 130）补齐 `RegExp.escape`、`Response/Request/Blob.bytes`、`Uint8Array` hex/base64、`Map/WeakMap getOrInsert*` 等缺失 API，并同步注入 PDF.js Worker，修复文件预览/PDF 资源不可用问题
- **终端复制/粘贴增强**：右侧终端（xterm.js）支持选中即复制、`Ctrl+C`/`Ctrl+V`（macOS 为 `Cmd`）及右键复制/粘贴菜单；无选区时 `Ctrl+C` 仍发送中断信号
- **长会话渲染优化**：向 dsh Web UI 注入 `content-visibility`，让离屏消息行跳过样式计算、布局与绘制，缓解长会话输入卡顿；ARM 设备默认启用（仅工作步骤行），可在设置中切换为全部消息行或关闭
- **HTTP 请求日志**：启用 `NODE_DEBUG=undici` 捕获后台请求，并格式化为 `→ GET/← 200` 形式的简洁日志，便于排查网络问题

## 使用方式

从 [Releases](https://github.com/xunxun10/deepseek-harness-desktop/releases) 下载对应平台压缩包：

- **Linux**：`tar.gz`，解压后运行 `deepseek-harness-desktop`
- **Windows**：便携 `zip`，解压后双击 `deepseek-harness-desktop.exe`
- **ARM64 分片包**：将 `.z01/.z02/...` 与主 zip 放在同一目录，用 7-Zip 等工具解压即可合并

首次运行会初始化 dsh profile（约 1~3 分钟），之后即开即用。卸载只需删除解压目录（如需彻底清理可一并删除用户目录 `~/.dsh`）。

## 开发

需要 Node.js >= 18、npm >= 9（建议 Node 20 LTS）。

```bash
./dev.sh run          # 一行启动（Linux / macOS / Git Bash）

# 或分步执行
npm install
npm run setup         # 下载当前平台 Node.js，并安装 dsh 到 vendor/
npm start
```

`dev.sh` 命令：`run`（root 下自动加 `--no-sandbox`）、`setup`、`check`、`build`、`pack`、`clean`、`help`。

> Electron 锁定 33.4.11（兼容 UOS V20 / Debian 10 的最低版本线），请勿随意升级大版本。

## 打包

| 目标平台 | 命令 | 说明 |
| --- | --- | --- |
| Linux ARM64 | `npm run dist:linux:arm64` | 在 ARM Linux / ARM runner 上执行 |
| Linux x64 | `npm run dist:linux:x64` | - |
| Windows x64 | `npm run dist:win:x64` | 生成便携 zip |
| 任意(仅目录) | `npm run dist:dir` | 快速验证 |

产物输出到 `dist/`：Linux 为 `.tar.gz`，Windows 为 `.zip`，命名为 `dsh-desktop-<os>-<arch>-<版本>.*`（仅便携包，不生成 deb / AppImage / NSIS）。版本号格式为 `<桌面版本>-dsh.<dsh版本>`，可用 `DESKTOP_VERSION` 自定义基础版本。

`npm run setup` 生成的 `vendor/` 会一并打包，终端用户无需联网或安装 Node.js。

## 数据与安全

- API Key 由 dsh 保存在 `~/.dsh/.credentials.yaml`（可用 `$DSH_HOME` 自定义），本客户端不读取、不转发、不打包。
- dsh 服务仅监听 `127.0.0.1`，不对外暴露。
- 详细说明见 [help/](help/) 目录。

## 目录结构

```
├── main.js / preload.js / renderer.js / index.html  # 主进程 / 桥接 / 界面
├── util/            # 配置、日志、dsh 进程管理
├── scripts/         # setup.js（准备运行时）、version.js
├── res/ help/ dts/  # 资源、帮助页、类型声明
└── dev.sh           # 开发脚本
```

## 常见问题

- **首次启动慢**：dsh 首次需初始化 profile（1~3 分钟），日志会实时提示。
- **端口被占用**：在设置中更换端口后重启服务。
- **服务异常**：查看「日志」选项卡，或重启服务。
- **校验运行时**：`npm run setup:check`。
