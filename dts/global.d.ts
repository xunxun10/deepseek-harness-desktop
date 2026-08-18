// renderer 中使用 window.electronAPI 的类型声明
interface ElectronAPI {
    CallSys: (msg: { type: string, data?: any }) => void;
    OnBgErrorMsg: (callback: (event: any, value: any) => void) => void;
    OnSysCall: (callback: (event: any, msg: { type: string, data?: any }) => void) => void;
    OnServerStatus: (callback: (event: any, status: any) => void) => void;
    OnServerLog: (callback: (event: any, entry: any) => void) => void;
    OnServerLogs: (callback: (event: any, logs: any[]) => void) => void;
}

interface Window {
    electronAPI?: ElectronAPI;
}
