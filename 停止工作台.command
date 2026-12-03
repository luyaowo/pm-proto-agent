#!/usr/bin/env bash
set -euo pipefail

PLIST_LABEL="com.pm-proto.workbench"
PLIST_PATH="${HOME}/Library/LaunchAgents/${PLIST_LABEL}.plist"
PID_FILE="${HOME}/.pm-proto-workbench/server.pid"
PORT="${PROTO_PORT:-4317}"

if command -v launchctl >/dev/null 2>&1; then
  launchctl bootout "gui/$(id -u)/${PLIST_LABEL}" >/dev/null 2>&1 || launchctl unload "${PLIST_PATH}" >/dev/null 2>&1 || true
fi

if [ -f "${PID_FILE}" ]; then
  PID="$(cat "${PID_FILE}" 2>/dev/null || true)"
  if [ -n "${PID}" ] && kill -0 "${PID}" 2>/dev/null; then
    kill "${PID}" 2>/dev/null || true
  fi
  rm -f "${PID_FILE}"
fi

if command -v lsof >/dev/null 2>&1; then
  PORT_PIDS="$(lsof -ti "tcp:${PORT}" 2>/dev/null || true)"
  if [ -n "${PORT_PIDS}" ]; then
    kill ${PORT_PIDS} 2>/dev/null || true
  fi
fi

echo "✅ 已停止 PM 原型工作台后台服务。"
