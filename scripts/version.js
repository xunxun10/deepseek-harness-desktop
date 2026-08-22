#!/usr/bin/env node
/**
 * version.js — 同步应用版本号, 使其带上 dsh 版本号, 便于快速识别
 *
 * 版本格式: <desktop版本>-dsh.<dsh版本>
 * 例: 0.1.0-dsh.0.1.0-rc.7
 *
 * dsh 版本来源: 环境变量 DSH_VERSION, 缺省从 scripts/setup.js 中读取
 * 桌面基础版本: 环境变量 DESKTOP_VERSION, 缺省 0.1.0
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PKG = path.join(ROOT, 'package.json');
const SETUP = path.join(ROOT, 'scripts', 'setup.js');

function readDshVersion() {
    if (process.env.DSH_VERSION) return process.env.DSH_VERSION;
    const src = fs.readFileSync(SETUP, 'utf8');
    const m = src.match(/DSH_VERSION\s*=\s*process\.env\.DSH_VERSION\s*\|\|\s*'([^']+)'/);
    if (m) return m[1];
    throw new Error('无法从 scripts/setup.js 读取 DSH_VERSION');
}

function main() {
    const dshVersion = readDshVersion();
    const pkg = JSON.parse(fs.readFileSync(PKG, 'utf8'));
    // 桌面基础版本: 优先环境变量 DESKTOP_VERSION, 其次取当前版本去掉 -dsh. 后缀(避免构建时回退),
    // 最后回退 0.1.0
    const curDesktop = (pkg.version || '').replace(/-dsh\..*$/, '');
    const desktopBase = process.env.DESKTOP_VERSION || curDesktop || '0.1.0';
    const version = `${desktopBase}-dsh.${dshVersion}`;

    // semver 合法性校验(内置简易规则: 不允许以数字开头分段混杂; 交给 npm 检查)
    const old = pkg.version;
    pkg.version = version;
    fs.writeFileSync(PKG, JSON.stringify(pkg, null, 2) + '\n');

    console.log(`版本号: ${old} -> ${version}`);
    console.log(`  desktop: ${desktopBase}`);
    console.log(`  dsh    : ${dshVersion}`);
    if (old === version) console.log('(已是最新)');
}

main();
