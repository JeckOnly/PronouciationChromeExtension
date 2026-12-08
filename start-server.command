#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ $# -gt 1 || ( $# -eq 1 && $1 != --install-autostart ) ]]; then
  echo "用法: bash start-server.command [--install-autostart]" >&2
  exit 2
fi
if [[ ${1:-} == --install-autostart && $(uname -s) != Darwin ]]; then
  echo "按需启动安装适用于 macOS。" >&2
  exit 1
fi
if [ ! -x .venv/bin/python ]; then
  python3 -m venv .venv
fi
if ! .venv/bin/python -c 'from importlib.metadata import version; assert version("pronunciada") == "1.2.0"' >/dev/null 2>&1; then
  .venv/bin/python -m pip install -r requirements.txt
fi
if [[ ${1:-} == --install-autostart ]]; then
  exec .venv/bin/python macos_autostart.py
fi
exec .venv/bin/python server.py
