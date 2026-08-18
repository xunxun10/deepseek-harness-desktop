#!/bin/bash
# ============================================================
# deepseek-harness-desktop 开发 / 构建脚本 (Linux / macOS / Git Bash)
#
# 用法: ./dev.sh <command> [options]
#
#   run         准备环境并启动应用(默认命令; run skip-setup 跳过运行时检查)
#   setup       准备内置运行时(下载 Node.js + 安装 dsh 到 vendor/)
#   check       校验内置运行时完整性
#   build       构建当前平台的安装包(Linux: AppImage+tar.gz; Windows: NSIS)
#   pack        构建并压缩为 zip(ARM64 自动分片)
#   clean       清理构建产物
#   help        显示此帮助信息
# ============================================================

S_DIR=$(dirname $(readlink -m $0))
PKG="$S_DIR/package.json"

function Info(){
    echo -e "\033[32m`date '+%Y-%m-%d %H:%M:%S'` Info: $1\033[0m";
}

function Error(){
    echo -e "\033[31m`date '+%Y-%m-%d %H:%M:%S'` Error: $1\033[0m";
}

function CheckOption(){
    if [ $? -ne 0 ]; then
        Error "$1";
        exit 1;
    fi
}

function _elapsed() {
    local t_start=$1
    local elapsed=$(($(date +%s) - t_start))
    Info "耗时: ${elapsed}s"
}

function show_help() {
    sed -n '4,14p' "$0" | sed 's/^# \{0,1\}//'
}

# ===== 平台检测 =====
function _detect_platform() {
    local arch=$(uname -m)
    local os=$(uname -s)

    if [[ "$os" == CYGWIN* || "$os" == MINGW* || "$os" == MSYS* || "$os" == Windows_NT ]]; then
        if [ "$arch" == "x86_64" ]; then
            PLATFORM="win"
            BUILD_CMD="npm run dist:win:x64"
            OUTPUT_NAME="deepseek-harness-desktop-win32-x64"
        else
            Error "不支持的 Windows 架构: $arch"
            exit 1
        fi
    elif [ "$os" == "Linux" ]; then
        if [ "$arch" == "x86_64" ]; then
            PLATFORM="linux.x86"
            BUILD_CMD="npm run dist:linux:x64"
            OUTPUT_NAME="deepseek-harness-desktop-linux-x64"
        elif [ "$arch" == "aarch64" ]; then
            PLATFORM="arm"
            BUILD_CMD="npm run dist:linux:arm64"
            OUTPUT_NAME="deepseek-harness-desktop-linux-arm64"
        else
            Error "不支持的 Linux 架构: $arch"
            exit 1
        fi
    else
        Error "不支持的操作系统: $os"
        exit 1
    fi
}

# ===== 准备环境并启动应用 =====
function run() {
    local t_start=$(date +%s)
    local skip_setup=0
    [ "$1" == "skip-setup" ] && skip_setup=1

    # 前置检查: 安装/构建期工具
    if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
        Error "未找到 node / npm。请先安装 Node.js >= 18 (安装与构建需要)"
        exit 1
    fi

    # 1. 依赖
    if [ ! -d "$S_DIR/node_modules/.bin" ]; then
        Info "安装依赖 (npm install) ..."
        (cd "$S_DIR" && npm install) || CheckOption "npm install 失败"
    else
        Info "依赖已就绪"
    fi

    # 2. 内置运行时 (Node + dsh 打包到 vendor/)
    if [ "$skip_setup" == "0" ]; then
        if (cd "$S_DIR" && npm run setup:check >/dev/null 2>&1); then
            Info "内置运行时已就绪"
        else
            Info "准备内置运行时 (下载 Node.js + 安装 dsh, 需要联网) ..."
            (cd "$S_DIR" && npm run setup) || CheckOption "npm run setup 失败"
        fi
    fi

    # 3. 启动
    local extra=""
    if [ "$(id -u)" == "0" ]; then
        Info "检测到 root 用户, 自动追加 --no-sandbox"
        extra="--no-sandbox"
    fi
    if [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ]; then
        Error "未检测到图形环境 (DISPLAY 为空), Electron 可能无法显示窗口"
    fi
    Info "启动应用 ..."
    cd "$S_DIR"
    exec ./node_modules/.bin/electron . $extra
}

# ===== 内置运行时 =====
function cmd_setup() {
    local t_start=$(date +%s)
    Info "准备内置运行时 (下载 Node.js + 安装 dsh, 需要联网) ..."
    (cd "$S_DIR" && npm run setup) || CheckOption "npm run setup 失败"
    _elapsed $t_start
}

function cmd_check() {
    local t_start=$(date +%s)
    Info "校验内置运行时 ..."
    (cd "$S_DIR" && npm run setup:check) || CheckOption "运行时校验失败"
    _elapsed $t_start
}

# ===== 构建 =====
function build() {
    local t_start=$(date +%s)
    _detect_platform
    Info "平台: $PLATFORM, 执行 $BUILD_CMD ..."
    (cd "$S_DIR" && $BUILD_CMD) || CheckOption "$BUILD_CMD 执行失败"
    _elapsed $t_start
}

# ===== 构建并压缩打包 =====
function pack() {
    local t_start=$(date +%s)
    _detect_platform
    local version=$(grep '"version"' "$PKG" | head -1 | awk -F '"' '{print $4}')
    local dist_dir="$S_DIR/dist"

    rm -f "$dist_dir/$OUTPUT_NAME"*.zip "$dist_dir/$OUTPUT_NAME"*.z0* 2>/dev/null

    build

    # 定位解包产物目录 (electron-builder 的目录名随架构/平台变化)
    local src_dir=""
    for d in "$dist_dir"/*unpacked*; do
        [ -d "$d" ] && src_dir="$d" && break
    done
    if [ -z "$src_dir" ]; then
        Error "未找到解包产物目录 ($dist_dir/*unpacked*)"
        exit 1
    fi

    Info "打包 $src_dir -> $OUTPUT_NAME-$version.zip ..."
    ( cd "$dist_dir" && \
      rm -rf "$OUTPUT_NAME" && \
      cp -rfa "$(basename "$src_dir")" "$OUTPUT_NAME" && \
      if [ "$PLATFORM" == "arm" ]; then
          zip -r -s 40m "$OUTPUT_NAME-$version.zip" "$OUTPUT_NAME"
      else
          zip -r "$OUTPUT_NAME-$version.zip" "$OUTPUT_NAME"
      fi && \
      rm -rf "$OUTPUT_NAME" ) || CheckOption "打包失败"

    _elapsed $t_start
}

# ===== 清理构建产物 =====
function clean() {
    local t_start=$(date +%s)
    Info "清理 dist 构建产物 ..."
    rm -rf "$S_DIR/dist/"*unpacked* \
           "$S_DIR/dist/"*.zip \
           "$S_DIR/dist/"*.z0* \
           "$S_DIR/dist/"*.AppImage \
           "$S_DIR/dist/"*.tar.gz \
           "$S_DIR/dist/"builder-*.yml \
           "$S_DIR/dist/"latest*.yml
    Info "清理完成"
    _elapsed $t_start
}

# ===== 主入口 =====
case "$1" in
    run|"")
        run "$2"
        ;;
    setup)
        cmd_setup
        ;;
    check)
        cmd_check
        ;;
    build)
        build
        ;;
    pack)
        pack
        ;;
    clean)
        clean
        ;;
    help|--help|-h)
        show_help
        ;;
    *)
        show_help
        exit 1
        ;;
esac
