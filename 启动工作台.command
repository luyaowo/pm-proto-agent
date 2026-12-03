#!/usr/bin/env bash
set -euo pipefail

# PM 原型工作台 · Mac 全自动安装与启动器
# 既支持同事双击运行，也支持交给任意 AI Agent 执行（支持参数：--restart / --no-open）

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
WORKBENCH_HOME="${HOME}/.pm-proto-workbench"
RUNTIME_DIR="${WORKBENCH_HOME}/runtime/node"
BIN_DIR="${WORKBENCH_HOME}/bin"
PID_FILE="${WORKBENCH_HOME}/server.pid"
LOG_FILE="${WORKBENCH_HOME}/server.log"
PORT="${PROTO_PORT:-4317}"
URL="http://127.0.0.1:${PORT}/"
NODE_VERSION="v22.14.0"

RESTART=0
NO_OPEN=0
for arg in "$@"; do
  case "$arg" in
    --restart) RESTART=1 ;;
    --no-open) NO_OPEN=1 ;;
  esac
done

mkdir -p "${WORKBENCH_HOME}" "${BIN_DIR}"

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
  # 检查 nvm / fnm 下已安装的 v22+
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

# 1. 生成统一 CLI 包装入口（任何 AI Agent 都能直接调用，不依赖项目解压位置）
CLI_WRAPPER="${BIN_DIR}/pm-proto"
cat > "${CLI_WRAPPER}" <<EOF
#!/usr/bin/env bash
exec "${NODE_BIN}" "${APP_DIR}/server/cli.js" "\$@"
EOF
chmod +x "${CLI_WRAPPER}"

# 2. 自动把 pm-proto 技能链接到常见 Mac AI 客户端的全局技能目录（不覆盖其他技能）
link_skill() {
  local target_root="$1"
  local target="${target_root}/pm-proto"
  mkdir -p "${target_root}"
  if [ -L "${target}" ] || [ ! -e "${target}" ]; then
    ln -sfn "${APP_DIR}/skill" "${target}"
    return 0
  fi
  # 若原本是普通目录且含 SKILL.md，同步更新为最新内容
  if [ -d "${target}" ]; then
    cp -f "${APP_DIR}/skill/SKILL.md" "${target}/SKILL.md"
  fi
}

link_skill "${HOME}/.agents/skills"
link_skill "${HOME}/.codex/skills"
link_skill "${HOME}/.claude/skills"
echo "✅ 已自动配置 pm-proto 技能（~/.agents / ~/.codex / ~/.claude）"

# 3. 幂等初始化本地数据目录（已有项目绝不覆盖）
"$NODE_BIN" "${APP_DIR}/server/cli.js" init >/dev/null

# 4. 启动或复用本地 4317 服务
stop_existing() {
  if [ -f "${PID_FILE}" ]; then
    local old_pid
    old_pid="$(cat "${PID_FILE}" 2>/dev/null || true)"
    if [ -n "$old_pid" ] && kill -0 "$old_pid" 2>/dev/null; then
      kill "$old_pid" 2>/dev/null || true
      sleep 0.6
    fi
    rm -f "${PID_FILE}"
  fi
}

if [ "$RESTART" -eq 1 ]; then
  stop_existing
fi

if curl -sf "${URL}api/config" >/dev/null 2>&1; then
  echo "✅ PM 原型工作台已在运行：${URL}"
else
  nohup env PROTO_PORT="${PORT}" "$NODE_BIN" "${APP_DIR}/server/index.js" > "${LOG_FILE}" 2>&1 &
  NEW_PID=$!
  echo "${NEW_PID}" > "${PID_FILE}"

  READY=0
  for _ in $(seq 1 30); do
    if curl -sf "${URL}api/config" >/dev/null 2>&1; then
      READY=1
      break
    fi
    sleep 0.2
  done

  if [ "$READY" -ne 1 ]; then
    echo "❌ 启动超时，请查看日志：${LOG_FILE}"
    tail -n 20 "${LOG_FILE}" 2>/dev/null || true
    exit 1
  fi
  echo "✅ PM 原型工作台已后台启动（PID ${NEW_PID}）：${URL}"
fi

if [ "$NO_OPEN" -eq 0 ] && command -v open >/dev/null 2>&1; then
  open "${URL}" >/dev/null 2>&1 || true
fi

echo ""
echo "--------------------------------------------------"
echo "  访问地址：${URL}"
echo "  CLI 入口：${CLI_WRAPPER}"
echo "  数据目录：${WORKBENCH_HOME}/store"
echo "  提示：服务已在后台运行，可以直接关闭本终端窗口。"
echo "--------------------------------------------------"
