#!/usr/bin/env bash
# Install the bundled rea-video CLI into a managed virtual environment.
#
# Usage: bash scripts/install_cli.sh [--asr] [--ocr] [--force]
#
# The environment lives at $DSH_HOME/rea-video/venv (override with
# REA_VIDEO_VENV or the DSH_REA_VIDEO_VENV injected by the plugin). On Unix, a
# `rea-video` symlink is placed in ~/.local/bin (override with
# REA_VIDEO_BIN_DIR), unless a different file or link is already there. The
# plugin also exposes the executable as $DSH_REA_VIDEO_CLI for the next shell
# call, even when ~/.local/bin is not on PATH.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$ROOT/python"
DSH_HOME_DIR="${DSH_HOME:-$HOME/.dsh}"
VENV="${REA_VIDEO_VENV:-${DSH_REA_VIDEO_VENV:-$DSH_HOME_DIR/rea-video/venv}}"
BIN_DIR="${REA_VIDEO_BIN_DIR:-$HOME/.local/bin}"
EXTRAS="${REA_VIDEO_EXTRAS:-ocr}"
FORCE=0

usage() {
  cat <<'EOF'
Install the bundled rea-video CLI into a managed virtual environment.
把插件自带的 rea-video CLI 装进托管虚拟环境。

Usage / 用法:
  bash scripts/install_cli.sh [--asr] [--ocr] [--force]

Options / 选项:
  --ocr      install the OCR extra (default) / 安装 OCR 依赖（默认）
  --asr      install the OCR and ASR extras / 安装 OCR 和本地语音识别依赖
  --force    recreate the virtual environment and replace an existing
             rea-video link / 重建虚拟环境，并替换已有的 rea-video 链接
  -h, --help show this help / 显示帮助

Environment / 环境变量:
  PYTHON_BIN        Python 3.10-3.14 interpreter to use
  REA_VIDEO_VENV    virtual environment directory
  REA_VIDEO_BIN_DIR directory for the rea-video symlink
  REA_VIDEO_EXTRAS  comma-separated extras (default: ocr)
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --asr) EXTRAS="ocr,asr"; shift ;;
    --ocr) EXTRAS="ocr"; shift ;;
    --force) FORCE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1 / 未知选项：$1" >&2; usage >&2; exit 2 ;;
  esac
done

if [ ! -f "$SRC/pyproject.toml" ] || [ ! -d "$SRC/rea_video" ]; then
  echo "✗ bundled CLI source is missing at $SRC / 找不到插件自带的 CLI 源码：$SRC" >&2
  exit 1
fi

case "$VENV" in
  ""|"/"|"$HOME")
    echo "✗ refusing to use unsafe virtual environment path: $VENV / 拒绝使用不安全的虚拟环境路径：$VENV" >&2
    exit 1
    ;;
esac

if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v ffprobe >/dev/null 2>&1; then
  echo "⚠ ffmpeg / ffprobe not found. rea-video needs them before it can analyze a video." >&2
  echo "⚠ 没找到 ffmpeg / ffprobe；装好之前 rea-video 不能分析视频。" >&2
fi

py_ok() { "$1" -c 'import sys; sys.exit(sys.version_info < (3, 10))' >/dev/null 2>&1; }
py_known() { "$1" -c 'import sys; sys.exit(not ((3, 10) <= sys.version_info[:2] <= (3, 14)))' >/dev/null 2>&1; }
CANDIDATES="python3.12 python3.11 python3.13 python3.10 python3.14 python3 python"
PY="${PYTHON_BIN:-}"
if [ -z "$PY" ]; then
  for candidate in $CANDIDATES; do
    if command -v "$candidate" >/dev/null 2>&1 && py_known "$candidate"; then
      PY="$candidate"
      break
    fi
  done
fi
if [ -z "$PY" ]; then
  for candidate in $CANDIDATES; do
    if command -v "$candidate" >/dev/null 2>&1 && py_ok "$candidate"; then
      PY="$candidate"
      echo "⚠ $("$PY" --version 2>&1) is outside the tested 3.10-3.14 range; dependency wheels may be missing." >&2
      echo "⚠ $("$PY" --version 2>&1) 超出测试过的 3.10–3.14 范围，依赖可能没有对应安装包。" >&2
      break
    fi
  done
fi
if [ -z "$PY" ] || ! py_ok "$PY"; then
  echo "✗ Python 3.10 or newer is required (found: ${PY:-none}). / 需要 Python ≥ 3.10（当前：${PY:-未找到}）。" >&2
  echo "  macOS: brew install python@3.12; Ubuntu: sudo apt install python3.12 python3.12-venv" >&2
  echo "  Then rerun: PYTHON_BIN=python3.12 bash \"$0\"" >&2
  exit 1
fi
echo "Using $PY ($("$PY" --version 2>&1)) / 使用 $PY"

VENV_BIN="bin"
case "$(uname -s 2>/dev/null || true)" in
  MINGW*|MSYS*|CYGWIN*) VENV_BIN="Scripts" ;;
esac
VENV_PY="$VENV/$VENV_BIN/python"
if [ "$VENV_BIN" = "Scripts" ]; then
  VENV_PY="$VENV/Scripts/python.exe"
fi

if [ "$FORCE" -eq 1 ] && [ -d "$VENV" ]; then
  if [ ! -f "$VENV/pyvenv.cfg" ]; then
    echo "✗ refusing to remove $VENV: it is not a Python virtual environment (no pyvenv.cfg)" >&2
    echo "✗ 拒绝删除 $VENV：它不是一个 Python 虚拟环境（没有 pyvenv.cfg）。" >&2
    exit 1
  fi
  echo "Removing existing virtual environment at $VENV / 删除已有的虚拟环境：$VENV"
  rm -rf "$VENV"
fi
if [ ! -x "$VENV_PY" ]; then
  mkdir -p "$(dirname "$VENV")"
  echo "Creating virtual environment at $VENV / 创建虚拟环境：$VENV"
  if ! "$PY" -m venv "$VENV"; then
    echo "✗ could not create a virtual environment. On Debian/Ubuntu install python3-venv." >&2
    echo "✗ 创建虚拟环境失败。Debian/Ubuntu 上请安装 python3-venv。" >&2
    exit 1
  fi
fi

echo "First install downloads Python packages from PyPI and may take several minutes."
echo "首次安装会从 PyPI 下载 Python 依赖，可能需要几分钟。"

# Build from a temporary copy so pip's build metadata never lands in the plugin
# directory, and so the install does not depend on the plugin staying at this
# path afterwards.
BUILD_DIR="$(mktemp -d "${TMPDIR:-/tmp}/rea-video-build.XXXXXX")"
trap 'rm -rf "$BUILD_DIR"' EXIT
cp -R "$SRC/." "$BUILD_DIR/"
rm -rf "$BUILD_DIR/rea_video.egg-info" "$BUILD_DIR/build"
if [ -n "$EXTRAS" ]; then
  SPEC="${BUILD_DIR}[${EXTRAS}]"
else
  SPEC="$BUILD_DIR"
fi
echo "Installing the bundled CLI ($SPEC) / 安装插件自带的 CLI"
"$VENV_PY" -m pip install --disable-pip-version-check "$SPEC"
# Keep the bundled source current even when the package version did not change.
"$VENV_PY" -m pip install --disable-pip-version-check --no-deps --force-reinstall "$BUILD_DIR"

CLI="$VENV/$VENV_BIN/rea-video"
if [ "$VENV_BIN" = "Scripts" ]; then
  CLI="$VENV/Scripts/rea-video.exe"
fi
if [ ! -x "$CLI" ]; then
  echo "✗ install finished but $CLI was not created / 安装结束但没有生成 $CLI" >&2
  exit 1
fi

if [ "$VENV_BIN" != "Scripts" ]; then
  mkdir -p "$BIN_DIR"
  LINK="$BIN_DIR/rea-video"
  if [ -d "$LINK" ] && [ ! -L "$LINK" ]; then
    echo "⚠ $LINK is a directory; skipping the symlink. / $LINK 是目录，跳过创建链接。" >&2
  elif [ -L "$LINK" ]; then
    CURRENT="$(readlink "$LINK" || true)"
    if [ "$CURRENT" = "$CLI" ]; then
      : # already points at the managed CLI
    elif [ "$FORCE" -eq 1 ]; then
      ln -sfn "$CLI" "$LINK"
    else
      echo "⚠ $LINK already points to $CURRENT; leaving it unchanged. Re-run with --force to replace it." >&2
      echo "⚠ $LINK 已指向 $CURRENT，保持不变；要替换请加 --force 重跑。" >&2
    fi
  elif [ -e "$LINK" ]; then
    if [ "$FORCE" -eq 1 ]; then
      ln -sfn "$CLI" "$LINK"
    else
      echo "⚠ $LINK already exists and is not the managed link; leaving it unchanged. Re-run with --force to replace it." >&2
      echo "⚠ $LINK 已存在且不是托管链接，保持不变；要替换请加 --force 重跑。" >&2
    fi
  else
    ln -s "$CLI" "$LINK"
  fi
  case ":$PATH:" in
    *":$BIN_DIR:"*) ;;
    *) echo "⚠ $BIN_DIR is not on PATH; the skill will use \$DSH_REA_VIDEO_CLI instead." >&2
       echo "⚠ $BIN_DIR 不在 PATH 里；skill 会用 \$DSH_REA_VIDEO_CLI 找到它。" >&2 ;;
  esac
fi

if "$CLI" --help >/dev/null 2>&1; then
  echo "✓ rea-video is installed and starts / rea-video 已安装并可启动"
else
  echo "✗ rea-video was installed but --help failed; run it once to see the error:" >&2
  echo "✗ rea-video 已安装但 --help 失败；直接运行一次看错误：" >&2
  "$CLI" --help || true
  exit 1
fi
echo "  executable / 可执行文件: $CLI"
echo "  venv / 虚拟环境:         $VENV"
if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v ffprobe >/dev/null 2>&1; then
  echo "⚠ ffmpeg / ffprobe are still missing; install them before analyzing a video." >&2
  echo "⚠ 仍然缺少 ffmpeg / ffprobe；分析视频前请先安装。" >&2
fi
echo "  next shell calls receive DSH_REA_VIDEO_CLI automatically; without it use the executable path above."
echo "  下一次 bash 调用会自动带上 DSH_REA_VIDEO_CLI；没有这个变量时用上面的可执行文件路径。"
