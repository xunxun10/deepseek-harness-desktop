/**
 * _download.js — 纯 Node 实现的 HTTPS 下载器(无第三方依赖)
 * 作为 setup.js 中系统下载工具失败时的回退方案
 */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

function download(url, dest, redirects = 5) {
  if (redirects < 0) throw new Error('重定向次数过多: ' + url);

  const mod = url.startsWith('https:') ? https : http;
  return new Promise((resolve, reject) => {
    const tmp = dest + '.tmp';
    const file = fs.createWriteStream(tmp);

    const req = mod.get(url, { headers: { 'User-Agent': 'dsh-desktop-setup' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        file.close();
        fs.rmSync(tmp, { force: true });
        resolve(download(res.headers.location, dest, redirects - 1));
        return;
      }
      if (res.statusCode !== 200) {
        file.close();
        fs.rmSync(tmp, { force: true });
        reject(new Error(`下载失败 HTTP ${res.statusCode}: ${url}`));
        return;
      }
      res.pipe(file);
      file.on('finish', () => {
        file.close(() => {
          fs.renameSync(tmp, dest);
          resolve();
        });
      });
    });

    req.on('error', (e) => {
      file.close();
      fs.rmSync(tmp, { force: true });
      reject(e);
    });

    req.setTimeout(60000, () => {
      req.destroy(new Error('下载超时: ' + url));
    });
  });
}

module.exports = { download };

// 允许直接运行: node scripts/_download.js <url> <dest>
if (require.main === module) {
  const [url, dest] = process.argv.slice(2);
  if (!url || !dest) { console.error('用法: node _download.js <url> <dest>'); process.exit(1); }
  download(url, dest).then(() => console.log('下载完成: ' + dest)).catch((e) => { console.error(e.message); process.exit(1); });
}
