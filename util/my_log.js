/**
 * my_log.js — 轻量日志(文件 + 控制台, 无第三方依赖)
 */

const fs = require('fs');
const path = require('path');
const { MyDate } = require('./my_util');

class MyLog {
    static Init(log_file_base, is_dev = false) {
        // log_file_base 不包含扩展名
        this.is_dev = !!is_dev;
        this.base = log_file_base;
        fs.mkdirSync(path.dirname(log_file_base), { recursive: true });
        this.Write('INFO', `logger initialized (${this.is_dev ? 'DEV' : 'PROD'})`);
    }

    static Write(level, info) {
        const line = `${MyDate.Now()} [${level}] ${info}`;
        if (this.base) {
            try {
                fs.appendFileSync(this.base + '.log', line + '\n', 'utf8');
            } catch (e) { /* 忽略写日志异常 */ }
        }
        if (level === 'ERROR') console.error(line);
        else if (level === 'WARN') console.warn(line);
        else console.log(line);
    }

    static Info(info)  { MyLog.Write('INFO', info); }
    static Warn(info)  { MyLog.Write('WARN', info); }
    static Error(info) { MyLog.Write('ERROR', info); }
    static Debug(info) { if (MyLog.is_dev) MyLog.Write('DEBUG', info); }
}

module.exports = MyLog;
