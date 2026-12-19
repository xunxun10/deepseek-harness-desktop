#!/bin/bash
# ============================================================
# deepseek-harness-desktop 开发 / 构建脚本 (Linux / macOS / Git Bash)
#
# 用法: ./dev.sh <command> [options]
#
#   run         准备环境并启动应用(默认命令; run skip-setup 跳过运行时检查)
#   setup       准备内置运行时(下载 Node.js + 安装 dsh 到 vendor/)
#   check       校验内置运行时完整性
#   build       仅构建解包目录(用于本地运行/增量更新), 不生成发行压缩包
#   pack        构建解包目录并分卷压缩为 zip 发布包(逐片: Windows<=200MB; Linux<=200MB)
#   incr        生成增量更新包（基于 dist.files.md5 对比）
#   incr label  仅生成 dist.files.md5 标签文件
#   new         小版本 +1（如 0.1.1 -> 0.1.2），末位递增；new major 大版本 +1（0.1.1 -> 0.2.0）
#   chg         将 change_log.txt 修改时间之后的 git 提交记录追加到最新变更
#   push        将本地多个 commit squash 后推送到远程
#   release     检查工作区、分支同步和 change_log 后创建并推送 v<版本> tag，触发 GitHub Actions 自动构建并发布 Release
#   sync        根据 remote_host.yml / .env 配置, 列出本地变更文件并 scp 同步到远程主机(同步前展示并确认)
#   clean       清理构建产物
#   help        显示此帮助信息
# ============================================================

S_DIR=$(dirname $(readlink -m $0))
PKG="$S_DIR/package.json"

function Info(){
    echo -e "\033[32m`date '+%Y-%m-%d %H:%M:%S'` Info: $1\033[0m";
}

function Warn(){
    echo -e "\033[33m`date '+%Y-%m-%d %H:%M:%S'` Warn: $1\033[0m";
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
    sed -n '4,20p' "$0" | sed 's/^# \{0,1\}//'
}

# ===== 平台检测 =====
# 是否运行在 Windows(Git Bash / MSYS / Cygwin / 原生)
function _is_windows() {
    local os=$(uname -s)
    [[ "$os" == CYGWIN* || "$os" == MINGW* || "$os" == MSYS* || "$os" == Windows_NT ]]
}

function _detect_platform() {
    local arch=$(uname -m)
    local os=$(uname -s)

    if _is_windows; then
        if [ "$arch" == "x86_64" ]; then
            PLATFORM="win"
            BUILD_CMD="npm run dist:win:x64"
            OUTPUT_NAME="deepseek-harness-desktop-win-x64"
            BUILD_DIR="win-unpacked"
            LABEL_FILE="dist.files.md5.win.txt"
        else
            Error "不支持的 Windows 架构: $arch"
            exit 1
        fi
    elif [ "$os" == "Linux" ]; then
        if [ "$arch" == "x86_64" ]; then
            PLATFORM="linux.x86"
            BUILD_CMD="npm run dist:linux:x64"
            OUTPUT_NAME="deepseek-harness-desktop-linux-x64"
            BUILD_DIR="linux-x64-unpacked"
            LABEL_FILE="dist.files.md5.linux-x64.txt"
        elif [ "$arch" == "aarch64" ]; then
            PLATFORM="arm"
            BUILD_CMD="npm run dist:linux:arm64"
            OUTPUT_NAME="deepseek-harness-desktop-linux-arm64"
            BUILD_DIR="linux-arm64-unpacked"
            LABEL_FILE="dist.files.md5.linux-arm64.txt"
        else
            Error "不支持的 Linux 架构: $arch"
            exit 1
        fi
    else
        Error "不支持的操作系统: $os"
        exit 1
    fi
}

# 按平台解析实际解包产物目录(native 构建为 linux-unpacked, 交叉/多架构为 linux-<arch>-unpacked);
# 成功时设置 SRC_DIR 为绝对路径并返回 0, 失败返回 1
function _resolve_unpacked() {
    local dist_dir="$S_DIR/dist"
    local candidates=""
    case "$PLATFORM" in
        arm)       candidates="linux-arm64-unpacked linux-unpacked" ;;
        linux.x86) candidates="linux-x64-unpacked linux-unpacked" ;;
        win)       candidates="win-unpacked" ;;
    esac
    local n
    for n in $candidates; do
        if [ -d "$dist_dir/$n" ]; then
            SRC_DIR="$dist_dir/$n"
            return 0
        fi
    done
    # 兜底: 通配查找
    local d
    for d in "$dist_dir"/*unpacked*; do
        if [ -d "$d" ]; then
            SRC_DIR="$d"
            return 0
        fi
    done
    SRC_DIR=""
    return 1
}

# ===== 准备环境并启动应用 =====
function run() {
    local t_start=$(date +%s)
    local skip_setup=0
    [ "$1" == "skip-setup" ] && skip_setup=1

    # 前置检查: node/npm 及版本(本项目要求 Node.js >= 18)
    if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
        Error "未找到 node / npm。请先安装 Node.js >= 18 (安装与构建需要)"
        exit 1
    fi
    local node_ver=$(node -v)
    local node_major=$(echo "$node_ver" | sed 's/^v//' | cut -d. -f1)
    if [ "$node_major" -lt 18 ]; then
        if _is_windows; then
            # Windows: 仅告警不阻断(项目运行时为内置 vendor/node, 系统 Node 仅用于 npm/构建)
            Warn "当前 Node.js 版本为 $node_ver, 低于推荐的 18, 继续运行。若 npm install / 构建报错请升级:"
            Warn "  从 https://nodejs.org 下载 LTS 安装包, 或 nvm-windows: nvm install 20 && nvm use 20"
        else
            Error "当前 Node.js 版本为 $node_ver, 本项目要求 >= 18。请升级后再运行:"
            Error "  Debian/Ubuntu(含树莓派 OS): curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt-get install -y nodejs"
            Error "  或使用 nvm: nvm install 20"
            exit 1
        fi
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
    if ! _is_windows && [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ]; then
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
# 仅构建解包目录(--dir), 不生成 tar.gz/zip 压缩包; pack 复用本函数后再自行分卷打包
function build() {
    local t_start=$(date +%s)
    _detect_platform
    # 先清理历史构建产物(旧 tar.gz/zip/解包目录等), 避免 dist 残留多个版本的包
    clean
    # electron-builder 解压到 <name>-unpacked.tmp 后再重命名; 若上次构建异常残留 .tmp, 
    # 重命名会因目录已存在而报 EPERM, 故构建前额外清理
    rm -rf "$S_DIR/dist/"*unpacked.tmp
    # 7-Zip 的 gzip 为单线程, -mx=9 在 ARM 上压缩数百 MB 需数十分钟;
    # 默认降到级别 1 大幅提速(体积略增), 需更高压缩比时用环境变量覆盖: ELECTRON_BUILDER_COMPRESSION_LEVEL=9
    if [ -z "${ELECTRON_BUILDER_COMPRESSION_LEVEL:-}" ]; then
        export ELECTRON_BUILDER_COMPRESSION_LEVEL=1
    fi
    local cmd="$BUILD_CMD -- --dir"
    Info "平台: $PLATFORM, 执行 $cmd (仅解包目录, 不生成压缩包) ..."
    # electron-builder 解压 Electron 到 <app>-unpacked.tmp 后 rename; Windows 上若刚解压的
    # exe/dll 恰被 Defender 等实时扫描锁定, rename 会偶发 EPERM. 重跑一次(全新 .tmp)通常即过.
    local tries=1 max_tries=3
    while true; do
        if ( cd "$S_DIR" && $cmd ); then
            break
        fi
        if [ "$tries" -ge "$max_tries" ]; then
            CheckOption "$BUILD_CMD 执行失败"
            break
        fi
        Info "#$tries rename/文件锁竞争疑因导致构建失败, 清理后重试(第 $((tries+1))/$max_tries 次)..."
        # 清掉本次残留的 .tmp, 令下次解压使用全新目录, 避免旧锁影晌
        rm -rf "$S_DIR/dist/"*.tmp
        tries=$((tries+1))
        sleep 2
    done
    _elapsed $t_start
}

# ===== 构建并压缩打包 =====
function pack() {
    local t_start=$(date +%s)
    _detect_platform
    local version=$(grep '"version"' "$PKG" | head -1 | awk -F '"' '{print $4}')
    local dist_dir="$S_DIR/dist"

    # build 仅产出解包目录(内部已 clean), pack 负责分卷打成发布 zip
    build

    # 按平台精确匹配解包产物目录(native 构建为 linux-unpacked, 交叉/多架构为 linux-<arch>-unpacked)
    if ! _resolve_unpacked; then
        Error "未找到解包产物目录 ($dist_dir/*unpacked*)"
        exit 1
    fi

    Info "打包 $SRC_DIR -> $OUTPUT_NAME-$version.zip ..."
    local src_name=$(basename "$SRC_DIR")
    # 清掉同名的旧分卷(含 7za 生成的 .zip.001/.002), 否则 7za 会把已存在分卷当作"多卷更新"而报"尚未实现"
    rm -f "$dist_dir/$OUTPUT_NAME-$version.zip"*
    # 将解包目录改名为临时打包目录(用 mv 避免整树复制, 操作完再 mv 回恢复)
    ( cd "$dist_dir" && rm -rf "$OUTPUT_NAME" && mv "$src_name" "$OUTPUT_NAME" ) \
        || { Error "重命名解包目录失败"; exit 1; }

    local zip_ok=1
    if [ "$PLATFORM" == "win" ]; then
        # Windows Git Bash 无 zip, 用 7za 分卷创建 zip, 每片 <= 200MB
        # electron-builder 26 起不再内置 7zip-bin 依赖, 7za 按需下载到其缓存目录;
        # 依次探测缓存 7za -> 旧版 node_modules/7zip-bin, 兼容新旧两种安装布局
        local ZA=""
        for cand in \
            "$HOME/.cache/electron-builder/7zip@1.0.0/7zip-win-x64-a34pt/bin/7za.exe" \
            "$HOME/.cache/electron-builder" \
            "$LOCALAPPDATA/electron-builder/Cache" \
            "$HOME/AppData/Local/electron-builder/Cache" \
            "$S_DIR/node_modules/7zip-bin/win/x64/7za.exe"
        do
            if [ -f "$cand" ]; then
                ZA="$cand"
                break
            fi
            # 缓存根目录下递归查找任意 7za.exe(Linux/Win 缓存布局各有差异)
            if [ -d "$cand" ]; then
                ZA=$(find "$cand" -name '7za.exe' 2>/dev/null | head -1)
                if [ -n "$ZA" ]; then break; fi
            fi
        done
        if [ -z "$ZA" ]; then
            Error "未找到 7za (请先执行 npm run dist:* 让 electron-builder 下载 7zip 到缓存)"
            ( cd "$dist_dir" && rm -rf "$src_name" && mv "$OUTPUT_NAME" "$src_name" ) >/dev/null 2>&1
            exit 1
        fi
        Info "Windows: 使用 7za($ZA) 分卷 zip, 每片不超过 200MB ..."
        ( cd "$dist_dir" && "$ZA" a -tzip -v200m -mx=1 -y "$OUTPUT_NAME-$version.zip" "$OUTPUT_NAME" ) || zip_ok=0
    else
        # Linux x64 / ARM64: 原生 zip 分卷, 每片 <= 200MB
        Info "Linux: 使用 zip 分卷, 每片不超过 200MB ..."
        ( cd "$dist_dir" && zip -q -r -s 200m "$OUTPUT_NAME-$version.zip" "$OUTPUT_NAME" ) || zip_ok=0
    fi

    # 把临时打包目录恢复为原名(解包目录), 成功/失败都恢复
    ( cd "$dist_dir" && rm -rf "$src_name" && mv "$OUTPUT_NAME" "$src_name" ) \
        || { Error "恢复解包目录失败"; exit 1; }
    [ "$zip_ok" == "1" ] || CheckOption "打包失败"

    _elapsed $t_start
}

# ===== 版本号递增 =====
# 本项目版本形如 <desktop版本>-dsh.<dsh版本> (如 0.1.1-dsh.0.1.0-rc.7),
# 仅递增 desktop 基础版本, 保留 -dsh. 后缀(该后缀由 scripts/version.js 在 setup 时按 dsh 版本同步)
function incr_version() {
    local t_start=$(date +%s)
    local full_ver=$(grep '"version"' "$PKG" | head -1 | awk -F '"' '{print $4}')
    if [ -z "$full_ver" ]; then
        Error "无法读取版本号"
        exit 1
    fi

    local ver="$full_ver"
    local dsh_suffix=""
    if [[ "$ver" == *"-dsh."* ]]; then
        dsh_suffix="-dsh.${ver#*-dsh.}"
        ver="${ver%%-dsh.*}"
    fi

    local major=$(echo "$ver" | cut -d. -f1)
    local minor=$(echo "$ver" | cut -d. -f2)
    local patch=$(echo "$ver" | cut -d. -f3)

    if [ "$1" == "major" ]; then
        local new_minor=$((minor + 1))
        local new_ver="$major.$new_minor.0$dsh_suffix"
        Info "升级大版本（中间位）"
    else
        local new_patch=$((patch + 1))
        local new_ver="$major.$minor.$new_patch$dsh_suffix"
        Info "升级小版本（末位）"
    fi

    sed -i "s/\"version\": \"$full_ver\"/\"version\": \"$new_ver\"/" "$PKG"
    Info "版本号: $full_ver -> $new_ver"

    # 在 change_log.txt 末尾追加空行和新版本信息
    local changelog="$S_DIR/change_log.txt"
    echo "" >> "$changelog"
    echo "$new_ver" >> "$changelog"
    Info "已更新 $changelog"
    _elapsed $t_start
}

# ===== 更新 changelog =====
function chg() {
    local t_start=$(date +%s)
    local changelog="$S_DIR/change_log.txt"
    local git_dir="$S_DIR"

    # 获取 change_log.txt 的最后修改时间（兼容 Linux/macOS）
    local mtime
    if [[ "$OSTYPE" == "darwin"* ]]; then
        mtime=$(stat -f %m "$changelog")
    else
        mtime=$(stat -c %Y "$changelog")
    fi

    # 获取该时间之后的 git 提交记录（排除 merge 提交）
    local new_entries
    new_entries=$(cd "$git_dir" && git log --since="@$mtime" --format="- %s" --no-merges --reverse 2>/dev/null)

    if [ -z "$new_entries" ]; then
        Info "没有新的 git 提交记录"
        _elapsed $t_start
        return
    fi

    Info "发现新的提交记录："
    echo "$new_entries"

    # 过滤掉已存在于 change_log.txt 中的条目，再追加到文件末尾
    local filtered=""
    while IFS= read -r entry; do
        if ! grep -qF -- "$entry" "$changelog" 2>/dev/null; then
            filtered="${filtered}${entry}"$'\n'
        fi
    done <<< "$new_entries"
    filtered=${filtered%$'\n'}

    if [ -z "$filtered" ]; then
        Info "所有条目均已存在，无需追加"
        _elapsed $t_start
        return
    fi

    Info "新增不重复的条目："
    echo "$filtered"

    echo "" >> "$changelog"
    echo "$filtered" >> "$changelog"

    local count=$(echo "$filtered" | wc -l)
    Info "已追加 ${count} 条记录到 change_log.txt"
    _elapsed $t_start
}

# ===== 增量更新 =====
function incr() {
    _detect_platform

    local t_start=$(date +%s)
    local label_flag=$1
    local version=$(grep '"version"' "$PKG" | awk -F '"' '{print $4}')

    if ! _resolve_unpacked; then
        Error "构建产物目录不存在，请先执行 build 或 pack"
        exit 1
    fi
    local build_dir=$(basename "$SRC_DIR")

    cd "$S_DIR"
    # 仅生成标签文件
    if [ -n "$label_flag" ]; then
        find "./dist/$build_dir/" -type f | xargs md5sum | sort > "$LABEL_FILE"
        Info "已生成标签文件: $LABEL_FILE"
        _elapsed $t_start
        return 0
    fi

    # 增量对比
    local new_md5=$(find "./dist/$build_dir/" -type f | xargs md5sum | sort)
    if [ ! -f "$LABEL_FILE" ]; then
        Error "标签文件 $LABEL_FILE 不存在，请先用 'incr label' 生成"
        exit 1
    fi
    local old_md5=$(cat "$LABEL_FILE" | sort)

    if [ "$new_md5" == "$old_md5" ]; then
        Info "文件未变化"
        _elapsed $t_start
        return 0
    fi

    local incr_dir="./dist/incr"
    local diff_files=$(diff <(echo "$new_md5") <(echo "$old_md5") | grep "^< " | sed -r 's#.*\s\*?./dist#./dist#g')
    Info "文件有变化:\n$diff_files"

    local arch_str=$(echo "$build_dir" | sed 's/-unpacked$//')
    local incr_tar_name="deepseek-harness-desktop.$version.${arch_str}.incr.tar.gz.zip"

    rm -rf "$incr_dir" && mkdir -p "$incr_dir"
    CheckOption "创建增量目录失败"

    local dist_dir=$(readlink -m "./dist/$build_dir")
    for file in $diff_files; do
        local abs_file=$(readlink -m "$file")
        local rel_path=${abs_file#$dist_dir/}
        local rel_dir=$(dirname "$rel_path")
        mkdir -p "$incr_dir/$rel_dir"
        CheckOption "创建增量目录失败"
        cp "$abs_file" "$incr_dir/$rel_path"
        CheckOption "复制文件失败"
    done

    Info "压缩增量文件到 $incr_tar_name"
    ( cd "$incr_dir" && tar -zcvf "../$incr_tar_name" * )
    CheckOption "压缩增量包失败"

    # 更新标签文件（md5 信息暂存到 dist 下）
    echo "$new_md5" > "dist/$LABEL_FILE"
    _elapsed $t_start
}

# ===== Squash 并推送 =====
function push() {
    local t_start=$(date +%s)

    local branch=$(git rev-parse --abbrev-ref HEAD)
    Info "当前分支: $branch"

    git fetch origin "$branch"
    CheckOption "git fetch 失败"

    local ahead=$(git rev-list --count @{u}..HEAD 2>/dev/null)
    if [ $? -ne 0 ]; then
        Error "没有上游分支，请先设置 upstream"
        exit 1
    fi

    if [ "$ahead" -eq 0 ]; then
        Info "没有需要推送的提交"
        _elapsed $t_start
        return
    fi

    if [ "$ahead" -eq 1 ]; then
        Info "仅 1 个提交，直接推送..."
        git push origin "$branch"
        CheckOption "git push 失败"
        Info "推送成功"
        _elapsed $t_start
        return
    fi

    local messages=$(git log --reverse --format="- %s" @{u}..HEAD | awk '!seen[$0]++')

    echo ""
    echo "以下 $ahead 个提交将被 squash 为 1 个提交："
    echo "$messages"
    echo ""
    read -p "是否继续? (y/N): " confirm
    if [ "$confirm" != "y" ] && [ "$confirm" != "Y" ]; then
        Info "已取消"
        _elapsed $t_start
        return
    fi

    Info "本地领先远程 ${ahead} 个提交，开始 squash..."

    git reset --soft HEAD~$ahead
    CheckOption "git reset 失败"

    local msg=$(echo "$messages"; echo "")
    git commit -e -m "$msg"
    CheckOption "git commit 失败"

    Info "Squash 完成，开始推送..."
    git push --force-with-lease origin "$branch"
    CheckOption "git push 失败"

    Info "推送成功"
    _elapsed $t_start
}

# ===== 发布: 创建并推送 v<版本> tag, 触发 GitHub Actions 构建并发布 Release =====
function release(){
    local t_start=$(date +%s)

    cd "$S_DIR" || exit 1

    local version=$(grep '"version"' "$PKG" | head -1 | awk -F '"' '{print $4}')
    if [ -z "$version" ]; then
        Error "无法读取版本号"
        exit 1
    fi
    if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$ ]]; then
        Error "版本号格式不支持: $version（期望 x.y.z 或 x.y.z-预发布标识）"
        exit 1
    fi
    local dsh_version
    dsh_version=$(sed -n "s/^const DSH_VERSION = process.env.DSH_VERSION || '\\([^']*\\)';.*/\\1/p" "$S_DIR/scripts/setup.js" | head -1)
    if [ -n "$dsh_version" ] && [[ "$version" != *"-dsh.$dsh_version" ]]; then
        Error "package.json 版本 ($version) 与 scripts/setup.js 的 DSH_VERSION ($dsh_version) 不一致，请先执行 npm run setup 同步版本号"
        exit 1
    fi
    Info "发布版本: $version"

    local dirty
    dirty=$(git status --porcelain)
    CheckOption "git status 执行失败"
    if [ -n "$dirty" ]; then
        Error "工作区存在未提交的改动，请先提交或清理后再发布"
        echo "$dirty"
        exit 1
    fi

    local branch
    branch=$(git rev-parse --abbrev-ref HEAD 2>/dev/null)
    CheckOption "获取当前分支失败"
    if [ "$branch" == "HEAD" ]; then
        Error "当前处于 detached HEAD 状态，请先切换到分支后再发布"
        exit 1
    fi
    local upstream
    if ! upstream=$(git rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null); then
        Error "当前分支没有上游分支，请先设置 upstream 并执行 ./dev.sh push"
        exit 1
    fi
    Info "当前分支: $branch（上游: $upstream）"
    git fetch origin
    CheckOption "git fetch 失败"
    local ahead behind
    ahead=$(git rev-list --count '@{u}..HEAD' 2>/dev/null)
    CheckOption "统计未推送提交失败"
    behind=$(git rev-list --count 'HEAD..@{u}' 2>/dev/null)
    CheckOption "统计远程领先提交失败"
    if [ "$ahead" -ne 0 ]; then
        Error "当前分支有 ${ahead} 个未推送提交，请先执行 ./dev.sh push"
        exit 1
    fi
    if [ "$behind" -ne 0 ]; then
        Error "当前分支落后远程 ${behind} 个提交，请先拉取并同步后再发布"
        exit 1
    fi

    local changelog="$S_DIR/change_log.txt"
    if [ ! -f "$changelog" ]; then
        Error "未找到变更日志: $changelog"
        exit 1
    fi
    if ! awk -v ver="$version" '{ line=$0; sub(/^[ \t]+/, "", line); sub(/[ \t\r]+$/, "", line); sub(/:$/, "", line); if (line == ver) found=1 } END { exit !found }' "$changelog"; then
        Error "change_log.txt 中未找到版本 ${version} 的变更记录，请先补充后再发布"
        exit 1
    fi

    local tag="v$version"
    if git rev-parse -q --verify "refs/tags/$tag" >/dev/null 2>&1; then
        Error "本地已存在 tag: $tag"
        exit 1
    fi
    local remote_tag
    if ! remote_tag=$(git ls-remote --tags origin "refs/tags/$tag"); then
        Error "查询远程 tag 失败，请检查网络或远程仓库配置"
        exit 1
    fi
    if [ -n "$remote_tag" ]; then
        Error "远程已存在 tag: $tag"
        exit 1
    fi

    Info "创建 tag: $tag"
    git tag "$tag"
    CheckOption "创建 tag 失败"

    Info "推送 tag 到远程并触发 GitHub Actions 自动发布..."
    if ! git push origin "refs/tags/$tag"; then
        Error "推送 tag 失败，已删除本地 tag: $tag"
        git tag -d "$tag" >/dev/null 2>&1
        exit 1
    fi

    Info "已推送 tag ${tag}，请前往 GitHub Actions 查看构建和 Release 发布进度"
    _elapsed $t_start
}

# ===== 远程同步 =====
# 配置文件: 项目根目录 $S_DIR 下, 位于 .env/ 目录(已被 .gitignore 忽略):
#   .env/remote_host.yml  远程主机信息
#
# remote_host.yml 结构示例:
#   ip: 192.168.3.78
#   ssh_port: 2222
#   project_dir_root: /root/cur_deepseek-harness-desktop
#   sync_type: svn            # 变更来源: svn(默认) | git
#   user: root                # 可选, SSH 用户名; 缺省取当前 $USER
# 注: 同步走 scp, 依赖 SSH 免密登录(密钥已加入远程 authorized_keys), 且远端目录已存在。
function _yml_get() {  # 简单 yaml 单行解析: _yml_get <file> <key>
    awk -F: -v key="$2" '
        { k=$1; gsub(/[ \t\r]/,"",k); if(k==key){ v=substr($0,index($0,":")+1); gsub(/^[ \t]+|[ \t\r"\047]+$/,"",v); print v; exit } }
    ' "$1"
}

function sync() {
    local t_start=$(date +%s)
    local yml="$S_DIR/.env/remote_host.yml"
    if [ ! -f "$yml" ]; then
        Error "缺少远程配置: $yml (含 ip / ssh_port / project_dir_root / sync_type)"
        exit 1
    fi
    local ip=$(_yml_get "$yml" ip)
    local ssh_port=$(_yml_get "$yml" ssh_port)
    local proj_root=$(_yml_get "$yml" project_dir_root)
    [ -z "$proj_root" ] && proj_root=$(_yml_get "$yml" peoject_dir_root)
    local sync_type=$(_yml_get "$yml" sync_type)
    local ruser=$(_yml_get "$yml" user)
    if [ -z "$ruser" ]; then
        ruser=$USER
        Warn "remote_host.yml 未配置 user, 将使用本机用户 $ruser; 若远端 SSH 用户不同请补充(如 user: root)"
    fi

    [ -z "$ip" ]        && { Error "未配置远程 ip"; exit 1; }
    [ -z "$ssh_port" ]  && ssh_port=22
    [ -z "$proj_root" ] && { Error "未配置远程项目根目录(project_dir_root)"; exit 1; }
    [ -z "$sync_type" ] && sync_type=svn

    # ---- 按 sync_type 收集变更文件(相对项目根路径) ----
    local files=""
    case "$sync_type" in
        svn)
            command -v svn >/dev/null 2>&1 || { Error "sync_type=svn 但未找到 svn 命令"; exit 1; }
            files=$(cd "$S_DIR" && svn status \
                | awk '{ c=substr($0,1,1);
                         if(c=="D" || c=="!") next;          # 忽略已删除/缺失: D(svn delete) 与 !(item 缺失/被删除)
                         p=substr($0,9); gsub(/\\/,"/",p);  # 剥离状态列(前8字符)并 \ 转为 /
                         if(p != "") print p }' \
                | grep -Evi '^(vendor/|node_modules/|dist/|\.git/|\.env)')
            ;;
        git)
            command -v git >/dev/null 2>&1 || { Error "sync_type=git 但未找到 git 命令"; exit 1; }
            files=$(cd "$S_DIR" && git status --porcelain \
                | awk '{ c=$1; p=substr($0,4); gsub(/\\/,"/",p);
                         if(c ~ /^D/) next;              # 排除已删除 D
                         if(p != "") print p }' \
                | grep -Evi '^(vendor/|node_modules/|dist/|\.git/|\.env)')
            ;;
        *)
            Error "不支持的 sync_type: $sync_type (支持 svn | git)"
            exit 1
            ;;
    esac

    files=$(echo "$files" | sed '/^$/d' | sort -u)
    if [ -z "$files" ]; then
        Info "没有需要同步的变更文件"
        _elapsed $t_start
        return 0
    fi

    # ---- 展示待同步文件并确认 ----
    local cnt=$(echo "$files" | wc -l | tr -d ' ')
    Info "以下 ${cnt} 个文件将同步到 ${ruser}@${ip}:${proj_root} (sync_type=$sync_type):"
    echo "--------------------------------------------------"
    echo "$files"
    echo "--------------------------------------------------"
    echo "(注: vendor/ node_modules/ dist/ .git/ .env 已自动排除; 已删除(D/!)的文件不会同步; 新增(?)的文件会同步)"
    read -p "是否继续 scp 同步? (y/N): " confirm
    if [ "$confirm" != "y" ] && [ "$confirm" != "Y" ]; then
        Info "已取消"
        _elapsed $t_start
        return 0
    fi

    # ---- 执行同步 ----
    local host="${ruser}@$ip"
    ( cd "$S_DIR" && while IFS= read -r f; do
        [ -z "$f" ] && continue
        if [ ! -f "$f" ]; then
            Warn "本地文件不存在(可能已删除), 跳过: $f"
            continue
        fi
        # 直接 scp 同步(预期已配置免密登录与远端目录存在)
        scp -P "$ssh_port" "$f" "${host}:${proj_root}/${f}" || { Error "scp 失败: $f"; exit 1; }
    done <<< "$files" ) || CheckOption "同步过程中出错"

    Info "同步完成: ${cnt} 个文件 -> ${host}:${proj_root}"
    _elapsed $t_start
}

# ===== 清理构建产物 =====
function clean() {
    local t_start=$(date +%s)
    Info "清理 dist 构建产物 ..."
    rm -rf "$S_DIR/dist/"*unpacked* \
           "$S_DIR/dist/"*.zip \
           "$S_DIR/dist/"*.z0* \
           "$S_DIR/dist/"*.zip.[0-9][0-9][0-9] \
           "$S_DIR/dist/"*.AppImage \
           "$S_DIR/dist/"*.tar.gz \
           "$S_DIR/dist/"builder-*.yml \
           "$S_DIR/dist/"latest*.yml \
           "$S_DIR/dist/incr" \
           "$S_DIR/dist.files.md5"*.txt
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
    new)
        incr_version "$2"
        ;;
    chg)
        chg
        ;;
    build)
        build
        ;;
    pack)
        pack
        ;;
    incr)
        incr "$2"
        ;;
    clean)
        clean
        ;;
    push)
        push
        ;;
    release)
        release
        ;;
    sync)
        sync
        ;;
    help|--help|-h)
        show_help
        ;;
    *)
        show_help
        exit 1
        ;;
esac
