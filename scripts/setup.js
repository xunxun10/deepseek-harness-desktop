#!/usr/bin/env node
/**
 * setup.js — 为 deepseek-harness-desktop 准备随应用分发的运行时
 *
 * 功能:
 *   1. 下载与当前平台匹配的 Node.js 运行时到 vendor/node
 *   2. 使用该运行时安装 @deepseek-ai/dsh 到 vendor/dsh
 *   3. 写入 vendor/runtime.json, 供主进程(main.js)解析使用
 *
 * 用法:
 *   node scripts/setup.js             # 为当前主机平台准备
 *   node scripts/setup.js --check     # 仅校验已有运行时
 *   node scripts/setup.js --force     # 强制重新下载/安装
 *
 * 交叉构建(高级):
 *   DSH_TARGET_PLATFORM=linux DSH_TARGET_ARCH=arm64 node scripts/setup.js
 *   注意: 原生模块(如果有)会按目标平台安装, 交叉构建在 Windows 上无法为 Linux
 *   编译原生模块。ARM Linux 构建请在 ARM Linux 主机或 CI(见 .github/workflows) 上进行。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, execSync, spawnSync, spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const VENDOR = path.join(ROOT, 'vendor');
// Node 版本要求: dsh 0.3.x 要求 ^24.22.3 || >=26.13.1, 故取 v24 最新 LTS
const NODE_VERSION = process.env.DSH_NODE_VERSION || 'v24.24.0';
const DSH_VERSION = process.env.DSH_VERSION || '0.3.0-rc.4';

// ---------- 目标平台解析 ----------
const HOST_PLATFORM = process.platform;   // win32 | linux | darwin
const HOST_ARCH = process.arch;           // x64 | arm64

const TARGET_PLATFORM = process.env.DSH_TARGET_PLATFORM || HOST_PLATFORM;
const TARGET_ARCH = process.env.DSH_TARGET_ARCH || HOST_ARCH;

const PLATFORM_ALIAS = {
  win32: { nodeName: 'win', ext: 'zip', bin: 'node.exe', npmCli: 'node_modules/npm/bin/npm-cli.js' },
  linux: { nodeName: 'linux', ext: 'tar.xz', bin: 'bin/node', npmCli: 'lib/node_modules/npm/bin/npm-cli.js' },
  darwin: { nodeName: 'darwin', ext: 'tar.gz', bin: 'bin/node', npmCli: 'lib/node_modules/npm/bin/npm-cli.js' },
};

function log(msg) { console.log('[setup] ' + msg); }
function warn(msg) { console.warn('[setup][warn] ' + msg); }
function err(msg) { console.error('[setup][error] ' + msg); process.exitCode = 1; }

// ---------- 工具 ----------
function crossPlatformCheck() {
  if (TARGET_PLATFORM !== HOST_PLATFORM) {
    warn(`交叉构建: 目标 ${TARGET_PLATFORM}-${TARGET_ARCH} != 主机 ${HOST_PLATFORM}-${HOST_ARCH}`);
    warn('若 dsh 依赖包含原生模块, 此方式产出的运行时可能不适用于目标平台。');
    warn('建议在目标平台(尤其是 ARM Linux)上直接执行 setup 或使用 CI 构建。');
  }
}

function isWin() { return TARGET_PLATFORM === 'win32'; }

function run(cmd, args, opts = {}) {
  log('$ ' + cmd + ' ' + args.join(' '));
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) throw new Error(`命令失败(${r.status}): ${cmd} ${args.join(' ')}`);
  return r;
}

// 流式执行: 实时透传 stdout/stderr(保持安装过程可见), 同时累计 stderr 供末尾解析 npm timing 摘要
function runStream(cmd, args, opts = {}) {
  log('$ ' + cmd + ' ' + args.join(' '));
  return new Promise((resolve, reject) => {
    const r = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    r.stdout.on('data', (d) => process.stdout.write(d));
    r.stderr.on('data', (d) => { process.stderr.write(d); stderr += d; });
    r.on('error', reject);
    r.on('close', (code) => resolve({ status: code, stderr }));
  });
}

// 从 npm timing 输出的 stderr 中解析各阶段耗时, 打印耗时 Top, 帮助定位安装卡点
function printNpmTiming(stderr) {
  const re = /npm timing ([^\s]+) Completed in ([0-9.]+)ms/g;
  const rows = [];
  let m;
  while ((m = re.exec(String(stderr))) !== null) rows.push({ stage: m[1], ms: parseFloat(m[2]) });
  if (!rows.length) return;
  rows.sort((a, b) => b.ms - a.ms);
  log('npm 各阶段耗时 (Top ' + Math.min(rows.length, 12) + '):');
  for (const r of rows.slice(0, 12)) {
    const label = r.ms >= 60000 ? (r.ms / 60000).toFixed(1) + 'm' : Math.round(r.ms) + 'ms';
    console.log('  ' + String(label).padStart(8) + '  ' + r.stage);
  }
}

// 失败时打印 stderr 末尾若干行, 便于看到真正的报错
function printTail(stderr, n = 15) {
  const lines = String(stderr || '').split('\n').filter(Boolean);
  if (lines.length) console.warn('  (stderr 末尾):\n  ' + lines.slice(-n).join('\n  '));
}

function extract(zipPath, destDir, srcDirName) {
    // 解压后目录名为 srcDirName, 最终移动到 destDir
    const parent = path.dirname(destDir);
    const extracted = path.join(parent, srcDirName);
    const psQuote = (s) => "'" + String(s).replace(/'/g, "''") + "'";

    // 清理残留的解压目录, 确保干净解压
    rmrf(extracted);
    fs.mkdirSync(parent, { recursive: true });

    if (isWin()) {
        // Windows 10 1803+ 自带 bsdtar(System32\tar.exe), 可直接解压 zip;
        // 使用绝对路径, 避免解析到 Git 自带的 GNU tar(不支持 zip)。
        const winTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
        if (fs.existsSync(winTar)) {
            run(winTar, ['-xf', zipPath, '-C', parent]);
        } else {
            // 旧系统回退到 .NET ZipFile.ExtractToDirectory(2 参数重载)。
            // 注意: 不使用 Expand-Archive -Force, PowerShell 7 在 CI 上会报
            // "Cannot find an overload for ExtractToDirectory and the argument count: 3"。
            run('powershell', [
                '-NoProfile', '-Command',
                `$ErrorActionPreference='Stop'; `
                + `Add-Type -AssemblyName System.IO.Compression.FileSystem; `
                + `[System.IO.Compression.ZipFile]::ExtractToDirectory(${psQuote(zipPath)}, ${psQuote(parent)})`,
            ]);
        }
    } else {
        // Linux / macOS 使用系统 tar 解压 tar.xz / tar.gz
        run('tar', ['-xf', zipPath, '-C', parent]);
    }

    if (!fs.existsSync(extracted)) {
        throw new Error(`解压失败, 未找到目录: ${extracted}`);
    }

    // 删除旧目录(带重试, Windows 上句柄可能延迟释放)
    rmrf(destDir);
    for (let i = 0; i < 5 && fs.existsSync(destDir); i++) {
        sleep(500);
        rmrf(destDir);
    }
    if (fs.existsSync(destDir)) {
        warn('旧目录删除失败, 改用复制方式: ' + destDir);
        fs.cpSync(extracted, destDir, { recursive: true });
        rmrf(extracted);
        return;
    }
    try {
        fs.renameSync(extracted, destDir);
    } catch (e) {
        warn(`重命名失败(${e.message}), 改用复制方式`);
        fs.cpSync(extracted, destDir, { recursive: true });
        rmrf(extracted);
    }
}

function sleep(ms) {
    const sab = new SharedArrayBuffer(4);
    Atomics.wait(new Int32Array(sab), 0, 0, ms);
}

function rmrf(p) { fs.rmSync(p, { recursive: true, force: true }); }

// ---------- 1. Node.js ----------
function ensureNode() {
  const nodeDir = path.join(VENDOR, 'node');
  const metaFile = path.join(VENDOR, 'node.meta.json');
  const nodeBin = PLATFORM_ALIAS[TARGET_PLATFORM].bin;

  const needDownload = () => !fs.existsSync(nodeDir) || !fs.existsSync(path.join(nodeDir, nodeBin));
  const metaMatches = () => {
    try {
      const m = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      return m.nodeVersion === NODE_VERSION && m.platform === TARGET_PLATFORM && m.arch === TARGET_ARCH;
    } catch { return false; }
  };

  if (!needDownload() && metaMatches()) {
    log(`Node.js ${NODE_VERSION} 已存在: ${nodeDir}`);
    return;
  }

  const archNames = {
    win32: { x64: 'x64', arm64: 'arm64' },
    linux: { x64: 'x64', arm64: 'arm64' },
    darwin: { x64: 'x64', arm64: 'arm64' },
  };
  const archName = archNames[TARGET_PLATFORM][TARGET_ARCH];
  if (!archName) throw new Error(`不支持的平台/架构: ${TARGET_PLATFORM}-${TARGET_ARCH}`);

  const plat = PLATFORM_ALIAS[TARGET_PLATFORM];
  const srcDirName = `node-${NODE_VERSION}-${plat.nodeName}-${archName}`;
  const fileName = `${srcDirName}.${plat.ext}`;
  const url = `https://nodejs.org/dist/${NODE_VERSION}/${fileName}`;
  const zipPath = path.join(VENDOR, fileName);

  log(`下载 Node.js ${NODE_VERSION} (${TARGET_PLATFORM}-${TARGET_ARCH}) ...`);
  log(`  ${url}`);
  fs.mkdirSync(VENDOR, { recursive: true });
  rmrf(path.join(VENDOR, srcDirName));
  rmrf(nodeDir);

  // 优先用系统 curl/wget, 失败回退 node https 下载(避免额外依赖)
  let ok = false;
  try {
    if (isWin()) {
      run('powershell', ['-NoProfile', '-Command',
        `[Net.ServicePointManager]::SecurityProtocol='Tls12'; Invoke-WebRequest -Uri '${url}' -OutFile '${zipPath}' -UseBasicParsing`]);
    } else {
      try { run('curl', ['-L', '--fail', '--retry', '3', '-o', zipPath, url]); }
      catch { run('wget', ['-O', zipPath, url]); }
    }
    ok = true;
  } catch (e) {
    // 回退: 使用本机 node 的 https 模块下载
    warn(`下载工具失败(${e.message}), 改用 node 内置 https 下载 ...`);
    const { download } = require('./_download');
    download(url, zipPath);
    ok = true;
  }
  if (!ok) throw new Error('Node.js 下载失败');

  log(`解压 ${fileName} ...`);
  extract(zipPath, nodeDir, srcDirName);
  fs.rmSync(zipPath, { force: true });

  fs.writeFileSync(metaFile, JSON.stringify({
    platform: TARGET_PLATFORM, arch: TARGET_ARCH, nodeVersion: NODE_VERSION,
    nodeBin, npmCli: PLATFORM_ALIAS[TARGET_PLATFORM].npmCli,
  }, null, 2));
  log(`Node.js 就绪: ${path.join(nodeDir, nodeBin)}`);
}

// ---------- 2. dsh ----------
async function ensureDsh() {
  const dshDir = path.join(VENDOR, 'dsh');
  const metaFile = path.join(VENDOR, 'dsh.meta.json');
  const dshCliJs = path.join(dshDir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');

  const needInstall = () => !fs.existsSync(dshCliJs);
  const metaMatches = () => {
    try {
      const m = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      return m.dshVersion === DSH_VERSION && m.platform === TARGET_PLATFORM && m.arch === TARGET_ARCH;
    } catch { return false; }
  };

  if (!needInstall() && metaMatches()) {
    log(`dsh ${DSH_VERSION} 已存在: ${dshDir}`);
    return;
  }

  const nodeDir = path.join(VENDOR, 'node');
  const nodeBin = path.join(nodeDir, PLATFORM_ALIAS[TARGET_PLATFORM].bin);
  const npmCli = path.join(nodeDir, PLATFORM_ALIAS[TARGET_PLATFORM].npmCli);
  if (!fs.existsSync(nodeBin)) throw new Error('Node.js 运行时缺失, 请先执行 node scripts/setup.js');

  log(`安装 @deepseek-ai/dsh@${DSH_VERSION} 到 ${dshDir} ...`);
  fs.mkdirSync(dshDir, { recursive: true });

  // 内置 node 的 V8 默认 old-space 上限约 2GB(64 位), ARM 设备上 npm 安装 dsh 时
  // 容易触发 "JavaScript heap out of memory"。通过命令行参数抬高上限;
  // 可用 DSH_NODE_MAX_OLD_SPACE 覆盖, 内存不足的设备可调低。
  const maxOldSpace = process.env.DSH_NODE_MAX_OLD_SPACE || '4096';
  // npm 11(Node 24 自带)默认会跳过未在 allowScripts 中声明的依赖安装脚本,
  // 导致 node-pty/koffi/dsh-subprocess-local 等 postinstall 不执行;
  // 这里安装的是随应用分发的内置运行时, 统一允许执行安装脚本。
  const npmArgs = ['--max-old-space-size=' + maxOldSpace,
    npmCli, 'install', '--prefix', dshDir,
    '--no-audit', '--no-fund', '--no-update-notifier',
    '--dangerously-allow-all-scripts',
    `@deepseek-ai/dsh@${DSH_VERSION}`];

  // 优先使用内置 node 直接运行 npm-cli.js, 保证环境一致
  // 注意: npm 的 EBADENGINE 等警告走 stderr, 在 PowerShell 中会被包装为错误,
  // 通过 loglevel=error + engine_strict=false 压制, 避免误判安装失败。
  // 将内置 node 所在目录置于 PATH 最前: npm 执行依赖的安装脚本(postinstall)时
  // 常以裸 `node` 启动子进程, 若解析到系统旧版 Node, 部分包(如 node-pty 的
  // ensure-spawn-helper)依赖高版本 API(如 import.meta.resolve)会失败。
  const npmEnv = {
    ...process.env,
    PATH: path.dirname(nodeBin) + (isWin() ? ';' : ':') + (process.env.PATH || ''),
    npm_config_loglevel: 'error',
    npm_config_engine_strict: 'false',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_update_notifier: 'false',
  };
  // 用 --loglevel=timing 捕获 npm 各阶段耗时, 安装过程中实时滚动输出, 结束打印耗时 Top
  const npmTimingArgs = ['--loglevel', 'timing'];
  let rt;
  try {
    rt = await runStream(nodeBin, npmArgs.concat(npmTimingArgs), { env: npmEnv });
    if (rt.status !== 0) {
      printTail(rt.stderr);
      throw new Error(`命令失败(${rt.status}): ${nodeBin} ${npmArgs.join(' ')}`);
    }
    printNpmTiming(rt.stderr);
  } catch (e) {
    warn(`使用内置 node 安装失败: ${e.message}`);
    warn('回退到系统 npm 安装 ...');
    const fallbackArgs = ['install', '--prefix', dshDir, '--no-audit', '--no-fund',
      '--dangerously-allow-all-scripts',
      `@deepseek-ai/dsh@${DSH_VERSION}`].concat(npmTimingArgs);
    rt = await runStream('npm', fallbackArgs, { env: npmEnv });
    if (rt.status !== 0) {
      printTail(rt.stderr);
      throw new Error(`系统 npm 安装失败(${rt.status})`);
    }
    printNpmTiming(rt.stderr);
  }

  if (!fs.existsSync(dshCliJs)) {
    throw new Error(`dsh 安装后未找到 CLI 入口: ${dshCliJs}`);
  }

  fs.writeFileSync(metaFile, JSON.stringify({
    platform: TARGET_PLATFORM, arch: TARGET_ARCH, dshVersion: DSH_VERSION,
    dshCliJs: path.relative(dshDir, dshCliJs).split(path.sep).join('/'),
  }, null, 2));
  log(`dsh 就绪: ${dshCliJs}`);
}

// ---------- 3. runtime.json ----------
function writeRuntime() {
  const nodeMeta = JSON.parse(fs.readFileSync(path.join(VENDOR, 'node.meta.json'), 'utf8'));
  const dshMeta = JSON.parse(fs.readFileSync(path.join(VENDOR, 'dsh.meta.json'), 'utf8'));
  const runtime = {
    platform: TARGET_PLATFORM,
    arch: TARGET_ARCH,
    node: {
      version: nodeMeta.nodeVersion,
      bin: nodeMeta.nodeBin,
      npmCli: nodeMeta.npmCli,
    },
    dsh: {
      version: dshMeta.dshVersion,
      cli: dshMeta.dshCliJs,
    },
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(VENDOR, 'runtime.json'), JSON.stringify(runtime, null, 2));
  log('已写入 vendor/runtime.json');
}

// ---------- --check ----------
function check() {
  const runtimeFile = path.join(VENDOR, 'runtime.json');
  if (!fs.existsSync(runtimeFile)) { err(`未找到 ${runtimeFile}, 请先执行 node scripts/setup.js`); return; }
  const rt = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
  const nodeBin = path.join(VENDOR, 'node', rt.node.bin);
  const dshCli = path.join(VENDOR, 'dsh', rt.dsh.cli);
  console.log('========== 运行时检查 ==========');
  console.log('  Node   :', path.join(VENDOR, 'node', rt.node.bin));
  console.log('   版本  :', rt.node.version);
  console.log('  DSH    :', dshCli);
  console.log('   版本  :', rt.dsh.version);
  console.log('  目标   :', `${rt.platform}-${rt.arch}`);
  if (!fs.existsSync(nodeBin)) err(`Node 二进制缺失: ${nodeBin}`);
  if (!fs.existsSync(dshCli)) err(`dsh CLI 缺失: ${dshCli}`);
  if (fs.existsSync(nodeBin) && fs.existsSync(dshCli)) {
    console.log('========== 检查通过, 可以打包 / 运行 ==========');
  }
}

// ---------- 主流程 ----------
async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--check')) { check(); return; }

  crossPlatformCheck();
  fs.mkdirSync(VENDOR, { recursive: true });
  ensureNode();
  await ensureDsh();
  writeRuntime();
  log('完成。可执行 npm start 启动应用, 或 npm run dist:* 打包。');
}

main().catch((e) => {
  err(e && e.message || String(e));
  process.exitCode = 1;
});
