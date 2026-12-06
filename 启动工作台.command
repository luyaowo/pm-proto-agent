#!/usr/bin/env bash
set -euo pipefail

# PM 工作台 · Mac 全自动安装与启动器
# 安装完成后会生成 ~/Applications/PM工作台.app（无黑框独立窗口）+ 开机后台常驻服务
# 以后再也不用敲终端或记网址，直接在 启动台 / 聚焦搜索 / Dock 点图标即可打开。

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
WORKBENCH_HOME="${HOME}/.pm-proto-workbench"
RUNTIME_DIR="${WORKBENCH_HOME}/runtime/node"
BIN_DIR="${WORKBENCH_HOME}/bin"
PID_FILE="${WORKBENCH_HOME}/server.pid"
LOG_FILE="${WORKBENCH_HOME}/server.log"
LAUNCH_AGENTS_DIR="${HOME}/Library/LaunchAgents"
PLIST_LABEL="com.pm-proto.workbench"
PLIST_PATH="${LAUNCH_AGENTS_DIR}/${PLIST_LABEL}.plist"
MAC_APP_DIR="${HOME}/Applications/PM工作台.app"
LEGACY_MAC_APP_DIR="${HOME}/Applications/PM原型工作台.app"
PORT="${PROTO_PORT:-4317}"
URL="http://127.0.0.1:${PORT}/"
NODE_VERSION="v22.14.0"

RESTART=0
NO_OPEN=0
NO_AUTOSTART=0
for arg in "$@"; do
  case "$arg" in
    --restart) RESTART=1 ;;
    --no-open) NO_OPEN=1 ;;
    --no-autostart) NO_AUTOSTART=1 ;;
  esac
done

mkdir -p "${WORKBENCH_HOME}" "${BIN_DIR}" "${HOME}/Applications"

check_node_22() {
  local candidate="$1"
  [ -x "$candidate" ] || return 1
  local major
  major="$("$candidate" -p "Number(process.versions.node.split('.')[0])" 2>/dev/null || echo 0)"
  [ "${major:-0}" -ge 22 ]
}

find_node() {
  local candidates=(
    "${RUNTIME_DIR}/bin/node"
    "$(command -v node 2>/dev/null || true)"
    "/opt/homebrew/bin/node"
    "/usr/local/bin/node"
  )
  if [ -d "${HOME}/.nvm/versions/node" ]; then
    while IFS= read -r p; do candidates+=("$p"); done < <(ls -1d "${HOME}/.nvm/versions/node"/v2[2-9]*/bin/node 2>/dev/null | sort -r || true)
  fi
  if [ -d "${HOME}/.local/share/fnm/node-versions" ]; then
    while IFS= read -r p; do candidates+=("$p"); done < <(ls -1d "${HOME}/.local/share/fnm/node-versions"/v2[2-9]*/installation/bin/node 2>/dev/null | sort -r || true)
  fi
  for bin in "${candidates[@]}"; do
    if [ -n "$bin" ] && check_node_22 "$bin"; then
      echo "$bin"
      return 0
    fi
  done
  return 1
}

install_portable_node() {
  local arch="x64"
  if [ "$(uname -m)" = "arm64" ]; then
    arch="arm64"
  fi
  local pkg="node-${NODE_VERSION}-darwin-${arch}.tar.gz"
  local tmp_dir
  tmp_dir="$(mktemp -d)"
  local tgz="${tmp_dir}/${pkg}"

  echo "未检测到 Node.js 22+，正在自动下载免安装运行环境（${NODE_VERSION} · ${arch}，不影响系统已有环境）..."
  if ! curl -fL --connect-timeout 10 --max-time 180 "https://registry.npmmirror.com/-/binary/node/${NODE_VERSION}/${pkg}" -o "$tgz"; then
    echo "国内镜像不可达，切换官方源下载..."
    curl -fL --connect-timeout 15 --max-time 240 "https://nodejs.org/dist/${NODE_VERSION}/${pkg}" -o "$tgz"
  fi

  rm -rf "${RUNTIME_DIR}"
  mkdir -p "${RUNTIME_DIR}"
  tar -xzf "$tgz" -C "${RUNTIME_DIR}" --strip-components=1
  rm -rf "$tmp_dir"
  echo "✅ Node.js ${NODE_VERSION} 自动准备完成。"
}

NODE_BIN="$(find_node || true)"
if [ -z "$NODE_BIN" ]; then
  install_portable_node
  NODE_BIN="${RUNTIME_DIR}/bin/node"
fi

NODE_VER="$("$NODE_BIN" -v)"
echo "✅ 运行环境就绪：${NODE_BIN} (${NODE_VER})"

# 1. 生成统一 CLI 包装入口
CLI_WRAPPER="${BIN_DIR}/pm-proto"
cat > "${CLI_WRAPPER}" <<EOF
#!/usr/bin/env bash
exec "${NODE_BIN}" "${APP_DIR}/server/cli.js" "\$@"
EOF
chmod +x "${CLI_WRAPPER}"

# 2. 自动把 pm-proto 技能注册到常见 Mac AI 客户端的全局技能目录
link_skill() {
  local target_root="$1"
  local target="${target_root}/pm-proto"
  mkdir -p "${target_root}"
  if [ -L "${target}" ] || [ ! -e "${target}" ]; then
    ln -sfn "${APP_DIR}/skill" "${target}"
    return 0
  fi
  if [ -d "${target}" ]; then
    cp -f "${APP_DIR}/skill/SKILL.md" "${target}/SKILL.md"
  fi
}
link_skill "${HOME}/.agents/skills"
link_skill "${HOME}/.codex/skills"
link_skill "${HOME}/.claude/skills"
echo "✅ 已自动配置 pm-proto 技能（~/.agents / ~/.codex / ~/.claude）"

# 3. 幂等初始化本地数据目录（绝不覆盖已有项目）
"$NODE_BIN" "${APP_DIR}/server/cli.js" init >/dev/null

# 4. 配置 Mac 开机后台自启 LaunchAgent（以后开机自动常驻，彻底告别终端）
stop_port_owner() {
  launchctl bootout "gui/$(id -u)/${PLIST_LABEL}" >/dev/null 2>&1 || true
  if [ -f "${PID_FILE}" ]; then
    local old_pid
    old_pid="$(cat "${PID_FILE}" 2>/dev/null || true)"
    if [ -n "$old_pid" ] && kill -0 "$old_pid" 2>/dev/null; then
      kill "$old_pid" 2>/dev/null || true
    fi
    rm -f "${PID_FILE}"
  fi
  if command -v lsof >/dev/null 2>&1; then
    local port_pids
    port_pids="$(lsof -ti "tcp:${PORT}" 2>/dev/null || true)"
    if [ -n "$port_pids" ]; then
      kill $port_pids 2>/dev/null || true
    fi
  fi
  sleep 0.5
}

if [ "$NO_AUTOSTART" -eq 0 ] && command -v launchctl >/dev/null 2>&1; then
  mkdir -p "${LAUNCH_AGENTS_DIR}"
  cat > "${PLIST_PATH}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${PLIST_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>${APP_DIR}/server/index.js</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PROTO_PORT</key>
    <string>${PORT}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${LOG_FILE}</string>
  <key>StandardErrorPath</key>
  <string>${LOG_FILE}</string>
</dict>
</plist>
EOF

  if [ "$RESTART" -eq 1 ] || ! curl -sf "${URL}api/config" >/dev/null 2>&1; then
    stop_port_owner
    launchctl bootstrap "gui/$(id -u)" "${PLIST_PATH}" >/dev/null 2>&1 || launchctl load -w "${PLIST_PATH}" >/dev/null 2>&1 || true
  fi
else
  if [ "$RESTART" -eq 1 ]; then
    stop_port_owner
  fi
  if ! curl -sf "${URL}api/config" >/dev/null 2>&1; then
    nohup env PROTO_PORT="${PORT}" "$NODE_BIN" "${APP_DIR}/server/index.js" > "${LOG_FILE}" 2>&1 &
    echo "$!" > "${PID_FILE}"
  fi
fi

# 等待服务就绪
READY=0
for _ in $(seq 1 30); do
  if curl -sf "${URL}api/config" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.2
done

if [ "$READY" -ne 1 ]; then
  # 兜底直接后台拉起
  nohup env PROTO_PORT="${PORT}" "$NODE_BIN" "${APP_DIR}/server/index.js" > "${LOG_FILE}" 2>&1 &
  echo "$!" > "${PID_FILE}"
  for _ in $(seq 1 25); do
    if curl -sf "${URL}api/config" >/dev/null 2>&1; then
      READY=1
      break
    fi
    sleep 0.2
  done
fi

if [ "$READY" -ne 1 ]; then
  echo "❌ 启动超时，请查看日志：${LOG_FILE}"
  tail -n 20 "${LOG_FILE}" 2>/dev/null || true
  exit 1
fi
echo "✅ 后台服务已常驻运行（开机自动启动）：${URL}"

# 5. 生成极轻 Mac 桌面应用 ~/Applications/PM工作台.app（无黑框、独立无地址栏窗口）
build_mac_app() {
  if [ -d "${LEGACY_MAC_APP_DIR}" ] && [ "${LEGACY_MAC_APP_DIR}" != "${MAC_APP_DIR}" ]; then
    rm -rf "${LEGACY_MAC_APP_DIR}"
  fi
  mkdir -p "${MAC_APP_DIR}/Contents/MacOS" "${MAC_APP_DIR}/Contents/Resources"
  cat > "${MAC_APP_DIR}/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>PM工作台</string>
  <key>CFBundleDisplayName</key>
  <string>PM工作台</string>
  <key>CFBundleIdentifier</key>
  <string>com.pm-proto.workbench.app</string>
  <key>CFBundleVersion</key>
  <string>0.2</string>
  <key>CFBundleShortVersionString</key>
  <string>0.2</string>
  <key>CFBundleExecutable</key>
  <string>launcher</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
EOF

  # 生成高清蓝色圆角 App 图标
  if command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1 && [ -f "${APP_DIR}/server/make-icon.js" ]; then
    local icon_tmp
    icon_tmp="$(mktemp -d)"
    local base_png="${icon_tmp}/icon.png"
    local iconset="${icon_tmp}/AppIcon.iconset"
    mkdir -p "${iconset}"
    if "$NODE_BIN" "${APP_DIR}/server/make-icon.js" "${base_png}" 2>/dev/null; then
      for sz in 16 32 128 256 512; do
        sips -z "$sz" "$sz" "${base_png}" --out "${iconset}/icon_${sz}x${sz}.png" >/dev/null 2>&1 || true
        local sz2=$((sz * 2))
        if [ "$sz2" -le 512 ]; then
          sips -z "$sz2" "$sz2" "${base_png}" --out "${iconset}/icon_${sz}x${sz}@2x.png" >/dev/null 2>&1 || true
        fi
      done
      iconutil -c icns "${iconset}" -o "${MAC_APP_DIR}/Contents/Resources/AppIcon.icns" >/dev/null 2>&1 || true
    fi
    rm -rf "${icon_tmp}"
  fi

  # 写入无黑框启动脚本：自动唤起服务 + 以独立 App 窗口打开（无地址栏、无标签栏）
  cat > "${MAC_APP_DIR}/Contents/MacOS/launcher" <<EOF
#!/usr/bin/env bash
URL="${URL}"
PLIST="${PLIST_PATH}"
if ! curl -sf "\${URL}api/config" >/dev/null 2>&1; then
  if [ -f "\${PLIST}" ]; then
    launchctl bootstrap "gui/\$(id -u)" "\${PLIST}" >/dev/null 2>&1 || launchctl kickstart -k "gui/\$(id -u)/${PLIST_LABEL}" >/dev/null 2>&1 || true
  fi
  if ! curl -sf "\${URL}api/config" >/dev/null 2>&1; then
    nohup env PROTO_PORT="${PORT}" "${NODE_BIN}" "${APP_DIR}/server/index.js" > "${LOG_FILE}" 2>&1 &
  fi
  for _ in \$(seq 1 25); do
    curl -sf "\${URL}api/config" >/dev/null 2>&1 && break
    sleep 0.2
  done
fi
if [ -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]; then
  nohup "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --app="\${URL}" >/dev/null 2>&1 &
elif [ -x "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" ]; then
  nohup "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" --app="\${URL}" >/dev/null 2>&1 &
else
  open "\${URL}"
fi
EOF
  chmod +x "${MAC_APP_DIR}/Contents/MacOS/launcher"
  touch "${MAC_APP_DIR}"
}

build_mac_app
echo "✅ 已创建桌面应用：${MAC_APP_DIR}（可直接拖进 Mac 底部程序坞 Dock）"

if [ "$NO_OPEN" -eq 0 ]; then
  "${MAC_APP_DIR}/Contents/MacOS/launcher" >/dev/null 2>&1 || open "${URL}" >/dev/null 2>&1 || true
fi

echo ""
echo "------------------------------------------------------------"
echo "  以后打开方式：⌘+空格 搜「PM工作台」，或把图标拖到 Dock 栏"
echo "  （开机自动常驻后台，无需再开终端、无需记网址）"
echo "  应用位置：${MAC_APP_DIR}"
echo "  网页备选：${URL}"
echo "------------------------------------------------------------"
