#!/usr/bin/env bash
# ./install.sh — link this repo into omp as a plugin
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if ! command -v omp >/dev/null 2>&1; then
	echo "install.sh: omp not found on PATH (install oh-my-pi first)" >&2
	exit 1
fi

omp plugin link "$REPO_DIR"

# A loose copy in the agent dir would register the provider a second time.
AGENT_DIR="${PI_CODING_AGENT_DIR:-$HOME/.omp/agent}"
LEGACY="$AGENT_DIR/extensions/cynos.ts"
if [ -e "$LEGACY" ]; then
	mv -f "$LEGACY" "$LEGACY.bak"
	echo "moved legacy $LEGACY -> $LEGACY.bak (now loaded from $REPO_DIR)"
fi

echo "installed omp-cynos; restart omp (or /reload-plugins). Key: /login cynos, or CYNOS_API_KEY, or ~/.config/cynos/key"
