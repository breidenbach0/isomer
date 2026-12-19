#!/usr/bin/env sh
set -eu

REPO_URL="${ISOMER_REPO_URL:-https://github.com/breidenbach0/isomer.git}"
APP_DIR="${ISOMER_INSTALL_DIR:-$HOME/.isomer/app}"
BIN_DIR="${ISOMER_BIN_DIR:-$HOME/.local/bin}"
PM="${ISOMER_PM:-npm}"

if ! command -v git >/dev/null 2>&1; then
  echo "Error: git is required to install Isomer." >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js 20+ is required to install Isomer." >&2
  exit 1
fi

NODE_MAJOR="$(node -p "Number(process.versions.node.split('.')[0])")"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "Error: Node.js 20+ is required (found v$(node -p "process.versions.node"))." >&2
  exit 1
fi

mkdir -p "$(dirname "$APP_DIR")" "$BIN_DIR"

if [ -d "$APP_DIR/.git" ]; then
  echo "Updating Isomer in $APP_DIR..."
  git -C "$APP_DIR" pull --ff-only
else
  echo "Cloning Isomer into $APP_DIR..."
  git clone --depth 1 "$REPO_URL" "$APP_DIR"
fi

cd "$APP_DIR"

case "$PM" in
  pnpm)
    if ! command -v pnpm >/dev/null 2>&1; then
      echo "Error: pnpm was requested (ISOMER_PM=pnpm) but is not installed." >&2
      exit 1
    fi
    pnpm install
    pnpm run build
    ;;
  bun)
    if ! command -v bun >/dev/null 2>&1; then
      echo "Error: bun was requested (ISOMER_PM=bun) but is not installed." >&2
      exit 1
    fi
    bun install
    bun run build
    ;;
  yarn)
    if ! command -v yarn >/dev/null 2>&1; then
      echo "Error: yarn was requested (ISOMER_PM=yarn) but is not installed." >&2
      exit 1
    fi
    yarn install
    yarn build
    ;;
  npm|*)
    npm install
    npm run build
    ;;
esac

cat > "$BIN_DIR/isomer" <<EOF
#!/usr/bin/env sh
exec node "$APP_DIR/packages/daemon/dist/cli.js" "\$@"
EOF
chmod +x "$BIN_DIR/isomer"

echo "Starting Isomer daemon..."
node "$APP_DIR/packages/daemon/dist/cli.js" start || true

echo ""
echo "Isomer is ready."
echo "Dashboard: http://127.0.0.1:4317"
echo "Launcher:  $BIN_DIR/isomer"
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "Tip: Add $BIN_DIR to your PATH to run 'isomer' from anywhere." ;;
esac
