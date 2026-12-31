#!/usr/bin/env sh
# fuc-code installer for macOS and Linux
#   curl -fsSL https://raw.githubusercontent.com/swarajchattaraj/fuc-cli/main/install.sh | sh
set -eu

REPO="swarajchattaraj/fuc-cli"
BIN_DIR="${FUC_INSTALL_DIR:-$HOME/.local/bin}"

say() { printf '  \033[35m>\033[0m %s\n' "$1"; }

printf '\n  \033[35mfuc-code installer\033[0m\n\n'

node_major() { node --version 2>/dev/null | sed 's/^v//; s/\..*//'; }

if command -v npm >/dev/null 2>&1 && [ "$(node_major || echo 0)" -ge 20 ] 2>/dev/null; then
  say "Installing fuc-code from npm..."
  npm install -g fuc-code@latest
else
  # No suitable Node.js: download a standalone binary from GitHub Releases.
  os=$(uname -s | tr '[:upper:]' '[:lower:]')
  arch=$(uname -m)
  case "$arch" in
    x86_64|amd64) arch=x64 ;;
    arm64|aarch64) arch=arm64 ;;
    *) echo "Unsupported architecture: $arch. Install Node.js 20+ and run: npm i -g fuc-code"; exit 1 ;;
  esac
  case "$os" in
    darwin|linux) ;;
    *) echo "Unsupported OS: $os"; exit 1 ;;
  esac
  url="https://github.com/$REPO/releases/latest/download/fuc-code-$os-$arch"
  say "Downloading $url"
  mkdir -p "$BIN_DIR"
  curl -fSL --progress-bar "$url" -o "$BIN_DIR/fuc-code"
  chmod +x "$BIN_DIR/fuc-code"
  case ":$PATH:" in
    *":$BIN_DIR:"*) ;;
    *) say "Add $BIN_DIR to your PATH, e.g.: echo 'export PATH=\"$BIN_DIR:\$PATH\"' >> ~/.profile" ;;
  esac
fi

printf '\n  \033[32mInstalled.\033[0m Open a project folder and run:\n\n    \033[36mfuc-code\033[0m\n\n'
