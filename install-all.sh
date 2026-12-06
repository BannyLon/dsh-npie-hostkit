#!/usr/bin/env bash
# 一键安装 dsh-npie-hostkit 的全部 6 个插件。
# 用法：
#   bash install-all.sh                       # 从 GitHub 逐个安装
#   bash install-all.sh --local /path/to/repo # 从本地仓库 link: 安装（开发用）
set -euo pipefail

PROFILE="desktop"
PLUGINS=(fold modeguide notify notrace search searchx)
LOCAL_DIR=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile) PROFILE="$2"; shift 2 ;;
    --local)   LOCAL_DIR="$2"; shift 2 ;;
    *) echo "未知参数: $1" >&2; exit 1 ;;
  esac
done

for p in "${PLUGINS[@]}"; do
  if [[ -n "$LOCAL_DIR" ]]; then
    spec="link:${LOCAL_DIR}/dsh-npie-${p}"
  else
    spec="github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-${p}"
  fi
  echo "→ 安装 dsh-npie-${p} (${spec})"
  dsh plugin --profile "$PROFILE" add "$spec"
done

echo "完成。用 'dsh plugin --profile $PROFILE list' 查看已安装插件。"
