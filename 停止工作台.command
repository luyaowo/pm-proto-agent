#!/usr/bin/env bash
set -euo pipefail

PID_FILE="${HOME}/.pm-proto-workbench/server.pid"

if [ -f "${PID_FILE}" ]; then
  PID="$(cat "${PID_FILE}" 2>/dev/null || true)"
  if [ -n "${PID}" ] && kill -0 "${PID}" 2>/dev/null; then
    kill "${PID}" 2>/dev/null || true
    echo "✅ 已停止 PM 原型工作台服务（PID ${PID}）。"
  else
    echo "ℹ️ 工作台服务当前未在运行。"
  fi
  rm -f "${PID_FILE}"
else
  echo "ℹ️ 未找到运行中的工作台服务记录。"
fi
