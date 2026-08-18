/**
 * my_util.js — 常用工具函数
 */

function pad2(n){ return n < 10 ? '0' + n : '' + n; }

class MyDate {
    /**
     * 格式化当前时间: YYYY-MM-DD HH:mm:ss
     */
    static Now() {
        const d = new Date();
        return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
               `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
    }

    /**
     * 今天日期: YYYY-MM-DD
     */
    static GetToday() {
        const d = new Date();
        return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    }

    /**
     * 格式化毫秒为可读时长
     */
    static Duration(ms) {
        ms = Math.max(0, ms | 0);
        const s = Math.floor(ms / 1000);
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const sec = s % 60;
        if (h > 0) return `${h}小时${m}分`;
        if (m > 0) return `${m}分${sec}秒`;
        return `${sec}秒`;
    }
}

class MyStr {
    /**
     * 截断字符串, 超过 max 长度时用 ... 结尾
     */
    static Truncate(str, max) {
        str = '' + (str == null ? '' : str);
        return str.length > max ? str.substring(0, max) + '...' : str;
    }

    /**
     * 去除首尾空白
     */
    static Trim(str) {
        return ('' + (str == null ? '' : str)).trim();
    }
}

// 同时支持浏览器(渲染进程<script>)与 Node(主进程 require)两种加载方式
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { MyDate, MyStr };
}
