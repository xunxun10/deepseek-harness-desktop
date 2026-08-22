/**
 * my_conf.js — 轻量 JSON 配置读写(无第三方依赖)
 * 提供 Get / Set / GetOrSet / GetRoot 接口
 */

const fs = require('fs');
const path = require('path');

class MyConf {
    /**
     * @param {string} cfg_path 配置文件路径
     * @param {object} defaults 默认配置(首次创建时写入)
     */
    constructor(cfg_path, defaults = {}) {
        this.cfg_path = cfg_path;
        if (!fs.existsSync(cfg_path)) {
            fs.mkdirSync(path.dirname(cfg_path), { recursive: true });
            fs.writeFileSync(cfg_path, JSON.stringify(defaults, null, 2), 'utf8');
        }
        this.Reload();
    }

    Reload() {
        try {
            // 剥离 UTF-8 BOM(部分编辑器保存时会添加, 否则 JSON.parse 会失败)
            const raw = fs.readFileSync(this.cfg_path, 'utf8').replace(/^\uFEFF/, '');
            this.parsed = JSON.parse(raw);
        } catch (e) {
            this.parsed = {};
        }
        if (!this.parsed || typeof this.parsed !== 'object') this.parsed = {};
    }

    GetRoot() {
        return this.parsed;
    }

    /**
     * 获取值; name 支持点路径, 如 'server.port'
     */
    Get(name, node = 'global') {
        if (name.indexOf('.') >= 0) {
            let cur = this.parsed;
            for (const k of name.split('.')) {
                if (cur == null || typeof cur !== 'object') return null;
                cur = cur[k];
            }
            return cur;
        }
        if (!this.parsed[node] || typeof this.parsed[node] !== 'object') return null;
        return this.parsed[node][name];
    }

    /**
     * 设置值并保存; name 支持点路径
     */
    Set(name, value, node = 'global') {
        if (name.indexOf('.') >= 0) {
            const keys = name.split('.');
            let cur = this.parsed;
            for (let i = 0; i < keys.length - 1; i++) {
                if (cur[keys[i]] == null || typeof cur[keys[i]] !== 'object') cur[keys[i]] = {};
                cur = cur[keys[i]];
            }
            cur[keys[keys.length - 1]] = value;
        } else {
            if (!this.parsed[node] || typeof this.parsed[node] !== 'object') this.parsed[node] = {};
            this.parsed[node][name] = value;
        }
        this.Save();
        return value;
    }

    GetOrSet(name, def_value, node = 'global') {
        const v = this.Get(name, node);
        if (v === null || v === undefined || v === '') {
            return this.Set(name, def_value, node);
        }
        return v;
    }

    Save() {
        fs.mkdirSync(path.dirname(this.cfg_path), { recursive: true });
        fs.writeFileSync(this.cfg_path, JSON.stringify(this.parsed, null, 2), 'utf8');
    }
}

module.exports = MyConf;
