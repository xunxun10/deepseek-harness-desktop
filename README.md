<div align="center">

<img src="res/img/dsh-desktop.png" alt="DeepSeek Harness Desktop" width="110" />

# DeepSeek Harness Desktop

**DeepSeek Harness (`dsh`) 的桌面客户端，内置运行环境，解压即用**

内置 **Node.js 运行时 + `@deepseek-ai/dsh`**，无需另行安装 Node.js 或等待 npx 下载；支持 Linux ARM64 / Linux x64 / Windows x64。

[![License](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Version](https://img.shields.io/badge/version-0.1.8-blue.svg)](https://github.com/xunxun10/deepseek-harness-desktop/releases)
[![Platform](https://img.shields.io/badge/platform-Linux%20ARM64%20%7C%20Linux%20x64%20%7C%20Windows%20x64-lightgrey.svg)](#打包)
[![Electron](https://img.shields.io/badge/Electron-33-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![Stars](https://img.shields.io/github/stars/xunxun10/deepseek-harness-desktop?style=social)](https://github.com/xunxun10/deepseek-harness-desktop/stargazers)

<p>
  <a href="#-为什么选-deepseek-harness-desktop">为什么选</a> ·
  <a href="#-界面预览">界面预览</a> ·
  <a href="#功能">功能</a> ·
  <a href="#使用方式">使用方式</a> ·
  <a href="#快速开始开发模式">快速开始</a> ·
  <a href="#打包">打包</a> ·
  <a href="#常见问题">常见问题</a>
</p>

</div>

***

## 🎯 为什么选 DeepSeek Harness Desktop

- **适合谁**：希望在桌面端直接使用 DeepSeek Harness，尤其是在 UOS / deepin ARM64 或 Windows 上不想折腾 Node.js 环境的用户。
- **补什么缺口**：把 Node.js 运行时、`dsh` 包、服务启停、健康检查、实时日志和内嵌 Web UI 打包成一个桌面应用，解压即用，无需命令行启动。
- **立即获取**：前往 [Releases](https://github.com/xunxun10/deepseek-harness-desktop/releases) 下载对应平台压缩包；如暂无发布包，可按下方「快速开始」从源码构建。

## 🖼️ 界面预览

<p align="center">
  <img src="res/img/demo.gif" alt="DeepSeek Harness Desktop 演示：内置运行时、内嵌 DSH Web、实时日志与设置" width="900" />
</p>

- 兼容平台: **Linux ARM64** / Linux x64 / Windows x64
- 官方 dsh 仓库: [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)(MIT)

## 功能

- 内置运行时(`vendor/`): 随应用分发 Node.js 与 `@deepseek-ai/dsh`, 点击即用
- 服务生命周期管理: 启动 / 停止 / 重启, 端口占用预检, 就绪健康检查
- 实时日志: dsh stdout/stderr 实时显示, 环形缓冲保留最近 2000 行
- 内嵌 Web UI: `<webview>` 加载 `http://127.0.0.1:<port>`, 无需手动打开浏览器
- 设置: 服务端口 / 工作目录(默认应用目录下 `var/`)/ 自动启动 / 就绪超时
- 原生菜单 + 快捷操作, 浅色简洁界面

## 使用方式

### 解压即用(便携 / 绿色版)

客户端把 Node.js 运行时与 dsh 一并内置(`vendor/`), **不依赖系统安装 Node.js / npm**, 产物解压后即可直接运行:

- **Linux**: `tar.gz` 便携包, 解压后直接运行其中的 `deepseek-harness-desktop` 可执行文件, 无需安装、无需 root 权限。
- **Windows**: 便携 zip, 解压后双击其中的 `deepseek-harness-desktop.exe` 即可, 免安装。
- **首次运行**: 会在可执行文件旁自动创建 `var/` 工作目录(解压目录只读时, 如 Program Files, 回退到用户数据目录),
  并初始化 dsh profile(1~3 分钟, 日志实时提示), 之后即开即用。
- **ARM64 分片**: ARM64 的 zip 会按每段 40MB 分片(`.z01/.z02/...`), 兼容 FAT32 拷贝;
  解压时请将所有分片与主 zip 放在**同一目录**, 用支持分卷的工具(如 7-Zip)解压, 会自动合并。
- **卸载/清理**: 运行期数据(密钥、agent 工作区等)保存在用户目录 `~/.dsh` 与 `var/`, 不污染应用目录,
  删除整个解压目录即可完成卸载。

## 架构

```
[ 渲染进程(界面) ]
  · index.html + renderer.js — 顶部工具栏 / 左侧信息面板 / Web 内嵌 / 日志
        │  CallSys('send-to-bgsys')  → 主进程
        │  CallWeb('send-to-web')    ← 主进程
        ▼
[ preload.js ]
  · contextBridge.exposeInMainWorld('electronAPI', ...)
        │  IPC
        ▼
[ 主进程(后台) ]
  · main.js          IPC 分发 / 配置 / 菜单 / 窗口
  · util/dsh_runner  dsh 子进程管理 (内置 node+dsh → 回退系统 npx)
        │  执行 / 输出
        ▼
[ 运行时 ]
  · vendor/node  内置 Node.js
  · vendor/dsh   内置 @deepseek-ai/dsh
```

## 版本号

版本号自动携带 dsh 版本, 便于快速识别: `<桌面版本>-dsh.<dsh版本>` (如 `0.1.0-dsh.0.1.0-rc.7`)。

- `npm run setup` 前会自动执行 `scripts/version.js` 同步版本号(dsh 版本取自 `scripts/setup.js` 中的 `DSH_VERSION`)。
- 窗口标题、关于对话框、产物文件名均显示该版本号。
- 如需自定义桌面基础版本: `DESKTOP_VERSION=0.2.0 npm run setup`。

## 快速开始(开发模式)

> **构建环境要求**: 开发/打包需本机安装 **Node.js >= 18** 与 npm >= 9(建议 Node 20 LTS)。
> ARM Linux 若版本过低, 会触发 EBADENGINE 警告, 且 electron-builder 打包可能失败。
> 升级示例(Debian/Ubuntu 含树莓派 OS): `curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt-get install -y nodejs`
> 若需与多个 Node 版本共存, 推荐 **nvm**: `nvm install 20 && nvm use`(项目内已提供 `.nvmrc`)。

```bash
# Linux / macOS / Git Bash 一行启动
./dev.sh run

# 或分步执行
npm install          # 1. 安装依赖
npm run setup        # 2. 下载当前平台 Node.js 并将 dsh 安装到 vendor/
npm start            # 3. 启动应用
```

`dev.sh` 常用命令: `run`(默认, 跳过运行时检查用 `run skip-setup`)、`setup`、`check`、`build`(构建当前平台便携包)、
`pack`(构建并压缩为便携 zip, 解压即用, ARM64 自动分片)、`clean`、`help`。
root 用户下 `run` 会自动追加 `--no-sandbox`。
`build` 默认使用压缩级别 1, 如需更小体积可用 `ELECTRON_BUILDER_COMPRESSION_LEVEL=9 ./dev.sh build` 覆盖。

> `npm run setup` 仅需联网一次; 之后 `vendor/` 会被 electron-builder 作为 `extraResources` 一并打包,
> 终端用户无需联网、无需安装 Node.js。

## 打包

| 目标平台        | 命令                         | 说明                          |
| ----------- | -------------------------- | --------------------------- |
| Linux ARM64 | `npm run dist:linux:arm64` | 在 **ARM Linux** 主机或 ARM runner 上执行 |
| Linux x64   | `npm run dist:linux:x64`   | - |
| Windows x64 | `npm run dist:win:x64`     | 生成便携 zip(解压即用)              |
| 任意(仅目录)    | `npm run dist:dir`         | 便于快速验证                      |

产物输出到 `dist/`。Linux 目标为 **tar.gz**、Windows 目标为 **zip**(均不生成 deb / AppImage / NSIS 包)。
产物命名统一为 `dsh-desktop-<os>-<arch>-<版本>.tar.gz/.zip`, 例如 `dsh-desktop-linux-arm64-0.1.0-dsh.0.1.0-rc.7.tar.gz`。

### ARM Linux 构建说明

- 推荐在 ARM Linux 主机(或 `ubuntu-24.04-arm` 类 ARM runner)上执行
  `npm run setup && npm run dist:linux:arm64`, 产出 tar.gz 便携包。
- 仓库内置 GitHub Actions 工作流 [`.github/workflows/build.yml`](.github/workflows/build.yml),
  自动在 ARM64 原生 runner 上构建并上传产物, 打 `v*` 标签时会同时发布到 GitHub Release, 无需本地 ARM 机器。
- 若在 x64 上交叉构建 ARM64(`DSH_TARGET_ARCH=arm64`), dsh 的原生模块
  (如 `node-addon-require-builtin`) 会按主机平台安装, 可能不适用于目标平台;
  因此**交叉构建仅适用于无原生模块的场景**。

### 版本一致性

- Electron / electron-builder 使用稳定版本组合: `electron 33.4.11`(Chromium 130), `electron-builder 26.15.3`, `node-gyp ^9.4.0`。
  - dsh 0.3 的菜单依赖 CSS Anchor Positioning(`position-area` 需 Chromium 129+), Electron 33 是满足该要求且仍兼容 UOS V20 / Debian 10(glibc 2.28)的最低版本线, 不要随意升到更高大版本。
- `.npmrc` 开启 `save-exact=true`, 精确锁定新装依赖版本, 避免不同主机解析出不同版本导致无法启动。
- 国内网络可在 `.npmrc` 中取消注释 `electron_mirror` 等镜像配置(需全员一致)。

### CI: GitHub Actions 与 Gitee

- 本仓库内置 `.github/workflows/build.yml`, 仅在 GitHub 托管时生效:
  - `workflow_dispatch`: 手动 Run workflow, 仅构建并上传 Actions artifacts, 不发布 Release;
  - `push tags: ['v*']`: 推送如 `v0.1.6-dsh.0.2.1-rc.5` 标签后, 自动构建 Linux ARM64 / Linux x64 / Windows x64 并创建 GitHub Release、上传各平台产物; 已有同名 Release 时会覆盖上传产物并更新说明;
  - Release 说明从 `change_log.txt` 中提取对应版本段落, 未找到时使用 GitHub 自动生成的 release notes;
  - 使用 `ubuntu-24.04-arm` 原生 ARM64 runner 构建 Linux ARM64 产物, `ubuntu-24.04` 构建 Linux x64, `windows-2022` 构建 Windows x64。
- 发布方式: 确认 `package.json` 版本与 `change_log.txt` 已同步并提交推送后, 执行 `./dev.sh release`,
  脚本会检查工作区、分支同步与变更日志, 创建并推送 `v<版本>` tag 触发自动构建与 Release。
- Gitee 对应功能是 **Gitee Go**(配置目录 `.workflow/*.yml` 或 Web 配置),
  已有 Release 插件可自动发版, 但其公共构建机以 x86 为主, 无原生 ARM64 runner;
  ARM 包需自建构建机或 QEMU 模拟, 原生模块场景不可靠。ARM Linux 构建与 Release 建议优先使用 GitHub Actions。

## 目录结构

```
├── main.js            # 主进程: 窗口 / 菜单 / IPC 分发
├── preload.js         # contextBridge: electronAPI
├── index.html         # 渲染界面
├── renderer.js        # 渲染逻辑
├── res/               # 样式与图标
├── util/
│   ├── my_conf.js     # JSON 配置读写
│   ├── my_log.js      # 文件 + 控制台日志
│   └── dsh_runner.js  # dsh 进程管理(内置运行时解析 / 启停 / 健康检查 / 日志)
├── scripts/
│   ├── setup.js       # 下载 Node + 安装 dsh 到 vendor/
│   └── _download.js   # 纯 Node 下载器(回退)
├── help/              # 帮助与关于页面
└── dts/               # 类型声明
```

## 密钥与隐私安全

- **API Key 存储**: 默认写入用户主目录 `~/.dsh/.credentials.yaml`(`$DSH_HOME` 可自定义, 另有 `~/.dsh/.env` 作为只读回退)。
  它属于运行期用户数据, 不在应用安装目录、不在 `vendor/` 内, **不会被打包进安装包**。
- **本客户端不读取、不转发、不落盘任何 API Key**: 密钥只在 dsh 服务进程与 DeepSeek 服务器之间使用, 存储与加解密完全由 dsh 负责。
- **防御性兜底**: 即使将 `DSH_HOME` 指到项目目录内, `.gitignore` 与 electron-builder `files` 排除规则
  也会拦截 `.dsh*`、`.credentials.yaml`、`.env` 等敏感文件, 避免误入库或误打包。
- 建议: 定期检查 `~/.dsh/.credentials.yaml` 的权限(仅本人可读写); 不要将该文件提交到任何仓库或分享。
- 服务仅监听本机: dsh 后台服务(默认端口 3080)只绑定到回环地址 `127.0.0.1`(localhost),
  **不对外网/局域网暴露**, 其他设备无法访问本机 dsh 服务。内嵌 Web UI 与本机浏览器访问均不受影响。

## 工作目录(var/)

- **默认工作目录 = 应用目录下的 `var/`**(dsh 进程的启动工作目录, agent 默认在此活动):
  - 开发模式: `<项目根>/var`
  - 打包便携版: `<可执行文件目录>/var`
  - 若解压目录只读(如 Program Files / 系统目录): 自动回退到 `<用户数据目录>/var`, 并写入日志提示。
- `var/` 已在 `.gitignore` 中忽略, 且 electron-builder `files` 中显式排除(`!var/**`), **不会入库、不会打进安装包**。
- 如需让 agent 操作真实项目, 在 dsh Web UI 内 "Choose workspace" 选择项目目录(由 dsh 记住在 `~/.dsh`),
  或在设置中修改工作目录后重启服务。

## 常见问题

- **首次启动慢**: 首次运行 dsh 需初始化 profile 环境(1~3 分钟), 日志会实时提示。
- **端口被占用**: 设置中更换端口后重启服务。
- **服务异常**: 查看「日志」选项卡定位问题, 或点击重启。
- **需要命令行调试**: `npm run setup:check` 校验内置运行时完整性。
- **代理/离线环境打包**: 首次 `npm run setup` 需联网下载 Node.js 与 dsh; 之后可离线打包。