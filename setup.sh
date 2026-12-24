#!/usr/bin/env bash
#
# Automated setup for AI Multi-Instance on macOS.
# Installs dashboard dependencies and detects supported agent CLIs,
# clones the repo, and leaves the dashboard ready to start.
# What must be done manually is listed in the final checklist.
#
# Usage (sources in order: raw GitHub, GitHub API, jsDelivr mirror):
#   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/icarloscornejo/claude-multi-instance/main/setup.sh || curl -fsSL -H 'Accept: application/vnd.github.raw' https://api.github.com/repos/icarloscornejo/claude-multi-instance/contents/setup.sh || curl -fsSL https://cdn.jsdelivr.net/gh/icarloscornejo/claude-multi-instance@main/setup.sh)"
#
set -euo pipefail

REPO_URL="https://github.com/icarloscornejo/claude-multi-instance.git"
INSTALL_DIR="${AI_MULTI_INSTANCE_DIR:-${CLAUDE_DASHBOARD_DIR:-${HOME}/claude-multi-instance}}"

step() { printf '\n\033[1;36m==> %s\033[0m\n' "$1"; }
ok()   { printf '\033[1;32m    ✓ %s\033[0m\n' "$1"; }
warn() { printf '\033[1;33m    ! %s\033[0m\n' "$1"; }

# Download with fallback: raw.githubusercontent may return 429 on corporate
# networks with a shared IP; jsDelivr serves the same file from a different CDN
fetch_remote_script() {
  curl -fsSL "$1" || curl -fsSL "$2"
}

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "This script is for macOS only." >&2
  exit 1
fi

# 1. Homebrew (also pulls in Xcode Command Line Tools, required for native modules)
step "Homebrew"
if command -v brew >/dev/null 2>&1; then
  ok "Homebrew already installed"
else
  # The Homebrew installer is interactive (asks for RETURN and the sudo password).
  # With "curl | bash" stdin is the pipe, not the keyboard: reconnect it to the real
  # terminal (/dev/tty). Without a terminal (e.g. CI), fall through to non-interactive mode.
  homebrew_installer="$(fetch_remote_script \
    https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh \
    https://cdn.jsdelivr.net/gh/Homebrew/install@master/install.sh)"
  if [[ -t 0 ]]; then
    /bin/bash -c "${homebrew_installer}"
  elif bash -c ': </dev/tty' 2>/dev/null; then
    /bin/bash -c "${homebrew_installer}" </dev/tty
  else
    NONINTERACTIVE=1 /bin/bash -c "${homebrew_installer}"
  fi
  ok "Homebrew installed"
fi
# Ensure brew is in PATH for this run (Apple Silicon uses /opt/homebrew, Intel /usr/local)
if [[ -x /opt/homebrew/bin/brew ]]; then
  eval "$(/opt/homebrew/bin/brew shellenv)"
elif [[ -x /usr/local/bin/brew ]]; then
  eval "$(/usr/local/bin/brew shellenv)"
fi

# 2. System dependencies
step "git, tmux, jq and node"
version_of() {
  # tmux only understands -V; everything else uses --version
  { "$1" --version 2>/dev/null || "$1" -V 2>/dev/null; } | head -1
}

for formula in git tmux jq; do
  if command -v "$formula" >/dev/null 2>&1; then
    ok "$formula already installed ($(version_of "$formula"))"
  else
    brew install "$formula"
    ok "$formula installed"
  fi
done

# The server uses import.meta.dirname, available since node 20.11: if there is an old
# node floating around (nvm, prior installs), install a current one via brew
node_is_recent() {
  command -v node >/dev/null 2>&1 && node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 20 || (major === 20 && minor >= 11) ? 0 : 1)'
}
if node_is_recent; then
  ok "node already installed ($(node --version))"
else
  brew install node
  if ! node_is_recent; then
    warn "The active node in PATH is still old ($(node --version 2>/dev/null)). node 20.11+ is required."
  else
    ok "node installed ($(node --version))"
  fi
fi

# 3. Agent CLIs are optional and authentication is never modified.
step "Agent CLIs"
agents_found=0
for agent_cli in claude codex agent agy; do
  if command -v "${agent_cli}" >/dev/null 2>&1; then
    ok "${agent_cli} detected ($(version_of "${agent_cli}"))"
    agents_found=$((agents_found + 1))
  else
    warn "${agent_cli} not found (optional; install it separately to use that provider)"
  fi
done
if [[ "${agents_found}" -eq 0 ]]; then
  warn "No supported AI CLI was detected. Custom commands and shell-only sessions still work."
fi

# 4. Dashboard repo + npm dependencies + frontend build
step "Dashboard"
is_fresh_clone=0
if [[ -d "${INSTALL_DIR}/.git" ]]; then
  ok "Repo already present at ${INSTALL_DIR}"
else
  git clone "${REPO_URL}" "${INSTALL_DIR}"
  ok "Repo cloned at ${INSTALL_DIR}"
  is_fresh_clone=1
fi

# All dependencies are public. On corporate machines, npm often points to a private
# registry with expired credentials (E401), either via ~/.npmrc or via npm_config_* /
# NPM_CONFIG_* environment variables that override even the project's .npmrc. The retry
# ignores all that configuration, only for this install, and uses the official public registry.
npm_install_with_clean_config() {
  (
    cd "${INSTALL_DIR}"
    for environmentVariable in $(compgen -e); do
      case "${environmentVariable}" in
        npm_config_*|NPM_CONFIG_*|NPM_TOKEN|NODE_AUTH_TOKEN) unset "${environmentVariable}" ;;
      esac
    done
    # npm requires userconfig and globalconfig to be different files
    emptyUserConfig="$(mktemp)"
    emptyGlobalConfig="$(mktemp)"
    installExitCode=0
    npm install --userconfig="${emptyUserConfig}" --globalconfig="${emptyGlobalConfig}" || installExitCode=$?
    rm -f "${emptyUserConfig}" "${emptyGlobalConfig}"
    exit "${installExitCode}"
  )
}

if [[ "${is_fresh_clone}" -eq 1 || ! -x "${INSTALL_DIR}/node_modules/.bin/tsx" ]]; then
  # A brand-new checkout (or an existing one that was cloned by hand and never had `npm install`
  # run in it) has no node_modules yet, so the update transaction below - which needs tsx and
  # proper-lockfile, both hoisted to the ROOT node_modules by this npm workspace - can't even be
  # launched until a first plain `npm install` has happened. Every later run of this script goes
  # through the transaction instead, once this initial install has bootstrapped it.
  if (cd "${INSTALL_DIR}" && npm install); then
    ok "npm dependencies installed"
  elif { warn "npm install failed with this machine's npm config. Retrying with a clean config..."; npm_install_with_clean_config; }; then
    ok "npm dependencies installed (corporate npm config ignored for this project only)"
  else
    warn "npm install failed even with a clean config. Diagnostics:"
    echo   "      npm config ls -l | grep -iE 'registry|auth|proxy'"
    echo   "      If the corporate network blocks registry.npmjs.org, renew the credentials"
    echo   "      for the internal registry (npm login) and retry:"
    echo   "        cd ${INSTALL_DIR} && npm install"
    exit 1
  fi
fi

# Fetches, fast-forwards (or tags-and-resets a content-identical divergence), installs
# dependencies if the lockfile changed, builds the frontend, and publishes it - all under the same
# cross-process lock the running server itself uses (server/src/updateTransaction.ts), so this can
# safely run whether or not `npm run dev` is already up in another terminal. See that module's
# header comment for why this one code path is shared instead of this script doing its own
# git/npm/build: a lock that only protected the server's OWN process would do nothing here, since
# this script is a completely separate OS process.
step "Update transaction (fetch, install, build, publish)"
if (cd "${INSTALL_DIR}" && node --import tsx server/src/updateTransaction.ts --run); then
  ok "Dashboard is up to date and its frontend is published"
else
  transaction_result="${INSTALL_DIR}/.update-state/transaction-result.json"
  if [[ -f "${transaction_result}" ]]; then
    blocked_reason="$(node -e "console.log(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).blockedReason || JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).error || 'unknown')" "${transaction_result}" 2>/dev/null || echo "unknown")"
    warn "Update transaction did not complete: ${blocked_reason}"
  else
    warn "Update transaction did not complete (no result file was written)."
  fi
  echo   "      Resolve the issue above, then rerun this script, or run manually:"
  echo   "        cd ${INSTALL_DIR} && node --import tsx server/src/updateTransaction.ts --run"
  exit 1
fi

# 5. Cursor status line: preserve any configured status line while adding the
# dashboard's snapshot writer. Cursor invokes this command with live structured
# context data, which cannot be recovered reliably from terminal escape output.
step "Cursor live metrics"
CURSOR_STATUSLINE_SCRIPT="${INSTALL_DIR}/server/scripts/dashboard-cursor-statusline.mjs"
CURSOR_CONFIG_DIR="${HOME}/.cursor"
CURSOR_CLI_CONFIG="${CURSOR_CONFIG_DIR}/cli-config.json"
CURSOR_STATUSLINE_SIDECAR="${CURSOR_CONFIG_DIR}/ai-multi-instance-statusline.json"
if command -v agent >/dev/null 2>&1; then
  CURSOR_STATUSLINE_SCRIPT="${CURSOR_STATUSLINE_SCRIPT}" \
  CURSOR_CLI_CONFIG="${CURSOR_CLI_CONFIG}" \
  CURSOR_STATUSLINE_SIDECAR="${CURSOR_STATUSLINE_SIDECAR}" \
  python3 - <<'PY'
import json
import os
import shlex
import tempfile
from pathlib import Path

config_path = Path(os.environ["CURSOR_CLI_CONFIG"])
sidecar_path = Path(os.environ["CURSOR_STATUSLINE_SIDECAR"])
script_path = Path(os.environ["CURSOR_STATUSLINE_SCRIPT"])

try:
    config = json.loads(config_path.read_text()) if config_path.exists() else {"version": 1}
except json.JSONDecodeError:
    raise SystemExit(f"Cursor CLI config is not valid JSON: {config_path}")

current = config.get("statusLine")
current_command = current.get("command") if isinstance(current, dict) else None
if isinstance(current, dict) and "dashboard-cursor-statusline.mjs" not in str(current_command):
    sidecar_path.parent.mkdir(parents=True, exist_ok=True)
    sidecar_path.write_text(json.dumps({"statusLine": current}, indent=2) + "\n")

status_line = dict(current) if isinstance(current, dict) else {}
status_line.update({
    "type": "command",
    "command": f"node {shlex.quote(str(script_path))}",
})
config["statusLine"] = status_line

config_path.parent.mkdir(parents=True, exist_ok=True)
with tempfile.NamedTemporaryFile("w", dir=config_path.parent, delete=False) as temporary:
    json.dump(config, temporary, indent=2)
    temporary.write("\n")
    temp_path = Path(temporary.name)
temp_path.replace(config_path)
PY
  ok "Cursor status line configured (existing custom line preserved)"
else
  warn "Cursor Agent is not installed; live Cursor metrics will be configured when setup is rerun after installation."
fi

# 6. Dev service: `npm run dev:all` as a launchd LaunchAgent (starts at login, restarts as a whole
#    when anything dies or hangs) plus the `midev` shell function to restart it. Placed before
#    ai.local so it stays installed even if Caddy setup aborts later. It never fails the setup:
#    every problem is a warning with a command to retry. Opt out with AI_MULTI_INSTANCE_SKIP_SERVICE=1.
step "Dev service (starts at login, restarts on failure)"
bash "${INSTALL_DIR}/scripts/dev-service.sh" setup || true

# 7. ai.local: hostname + reverse proxy, so the dashboard is reachable at
#    http://ai.local with no port suffix, while the dashboard's own server keeps listening on
#    its normal unprivileged port 3001 (macOS refuses to bind :80 without root).
#    Caddy is installed as a brew service (a LaunchDaemon running as root, brew's
#    standard way to let a service bind privileged ports) and proxies 80 -> 3001
#    using the repo's Caddyfile.
step "ai.local"

# Needs a controlling terminal for sudo to prompt for the password (sudo talks to
# /dev/tty directly, not stdin, so this works even when stdin is itself a pipe).
# Without one (e.g. CI), skip with instructions instead of hanging.
have_sudo_tty() { bash -c ': </dev/tty' 2>/dev/null; }
run_as_root() { sudo "$@"; }

# Both an A and an AAAA record: hostname resolvers that try IPv6 first (curl,
# browsers) can otherwise stall for several seconds waiting on a network AAAA
# lookup before falling back to the A record from this file.
hosts_v4_line='127.0.0.1  ai.local claude.local'
hosts_v6_line='::1  ai.local claude.local'
hosts_v4_done=1
hosts_v6_done=1
grep -qE '^[[:space:]]*127\.0\.0\.1[[:space:]].*ai\.local([[:space:]]|$)' /etc/hosts 2>/dev/null || hosts_v4_done=0
grep -qE '^[[:space:]]*::1[[:space:]].*ai\.local([[:space:]]|$)' /etc/hosts 2>/dev/null || hosts_v6_done=0
missing_hosts_lines=()
[[ "${hosts_v4_done}" -eq 0 ]] && missing_hosts_lines+=("${hosts_v4_line}")
[[ "${hosts_v6_done}" -eq 0 ]] && missing_hosts_lines+=("${hosts_v6_line}")

if [[ "${#missing_hosts_lines[@]}" -eq 0 ]]; then
  ok "ai.local already in /etc/hosts"
elif ! have_sudo_tty; then
  warn "No terminal available to prompt for sudo. Add these lines to /etc/hosts manually:"
  for line in "${missing_hosts_lines[@]}"; do echo "        ${line}"; done
else
  printf '%s\n' "${missing_hosts_lines[@]}" | run_as_root tee -a /etc/hosts >/dev/null
  ok "ai.local added to /etc/hosts (claude.local kept as an alias)"
fi

if command -v caddy >/dev/null 2>&1; then
  ok "caddy already installed ($(caddy version 2>/dev/null | head -1))"
else
  brew install caddy
  ok "caddy installed"
fi

# cloudflared powers both remote-access tunnels: the Quick Tunnel the server spawns, and the
# Named Tunnel connector that runs as its own LaunchAgent. It is upgraded on every run, not just
# installed: it is network-facing and ships its own trusted CA set, so a stale binary stays
# exposed (e.g. Cloudflare's 2026-10 eMudhra advisory, fixed in 2026.10.2).
tunnel_service_target="gui/$(id -u)/com.ai-multi-instance.tunnel"
if ! command -v cloudflared >/dev/null 2>&1; then
  brew install cloudflared
  ok "cloudflared installed"
elif brew list --versions cloudflared >/dev/null 2>&1; then
  cloudflared_before="$(cloudflared --version 2>/dev/null | head -1)"
  # brew upgrade refreshes its index first and is a no-op when already current
  if ! brew upgrade cloudflared; then
    warn "brew upgrade cloudflared failed; retry it manually"
  fi
  cloudflared_after="$(cloudflared --version 2>/dev/null | head -1)"
  if [[ "${cloudflared_before}" == "${cloudflared_after}" ]]; then
    ok "cloudflared up to date (${cloudflared_after})"
  else
    ok "cloudflared upgraded (${cloudflared_after})"
    # A running connector keeps the old binary until restarted. Only kick it if it is running,
    # so a tunnel stopped on purpose (no enabled sentinel) stays stopped.
    if launchctl print "${tunnel_service_target}" 2>/dev/null | grep -q 'pid = '; then
      launchctl kickstart -k "${tunnel_service_target}"
      ok "Named Tunnel connector restarted on the new cloudflared"
    fi
  fi
else
  warn "cloudflared at $(command -v cloudflared) was not installed with Homebrew: keep it at 2026.10.2+ yourself"
fi

# Local HTTPS (mkcert + a generated Caddyfile.https) used to exist for the PWA, which
# required a secure context to be installable. The PWA is gone; clean up any leftovers
# from an older run of this script so Caddy doesn't keep a stale :443 listener around.
# Both paths are gitignored, so a plain "git pull" never removes them on its own.
if [[ -f "${INSTALL_DIR}/Caddyfile.https" || -d "${INSTALL_DIR}/certs" ]]; then
  rm -f "${INSTALL_DIR}/Caddyfile.https"
  rm -rf "${INSTALL_DIR}/certs"
  ok "Removed leftover local-HTTPS files (Caddyfile.https, certs/)"
fi

caddyfile_import="import ${INSTALL_DIR}/Caddyfile"
brew_caddyfile="$(brew --prefix)/etc/Caddyfile"
if [[ -f "${brew_caddyfile}" ]] && grep -qF "${caddyfile_import}" "${brew_caddyfile}"; then
  caddy_config_done=1
else
  caddy_config_done=0
fi

# Restarts Caddy if it's already running (picks up a possibly-changed Caddyfile, e.g. this very
# update switching its upstream from Vite's port to the dashboard server's), or starts it if it
# isn't. The previous version of this script only ever restarted an already-started Caddy and
# silently did nothing otherwise, which could leave ai.local unreachable after an apparently
# successful run - fixed here since this whole section was already being rewritten.
start_or_restart_caddy() {
  if run_as_root brew services list 2>/dev/null | grep -qE '^caddy\s+started'; then
    run_as_root brew services restart caddy >/dev/null
  else
    run_as_root brew services start caddy >/dev/null
  fi
}

if [[ "${caddy_config_done}" -eq 1 ]]; then
  ok "Caddy already configured to proxy ai.local"
  if have_sudo_tty; then
    start_or_restart_caddy
    ok "Caddy is running with the current dashboard config"
  else
    warn "No terminal available to prompt for sudo: could not confirm Caddy is running."
    echo   "      Run manually: sudo brew services restart caddy"
    exit 1
  fi
elif ! have_sudo_tty; then
  warn "No terminal available to prompt for sudo. To finish ai.local setup manually:"
  echo   "        echo '${caddyfile_import}' >> $(brew --prefix)/etc/Caddyfile"
  echo   "        sudo brew services start caddy"
  exit 1
else
  echo "${caddyfile_import}" >> "${brew_caddyfile}"
  ok "Caddy configured to proxy ai.local"
  # brew services runs Caddy as a root LaunchDaemon (sudo needed once here, not for
  # "npm run dev"), so it can bind port 80 and keeps running across reboots.
  start_or_restart_caddy
  ok "Caddy running as a system service (survives reboots)"
fi

# 8. Final checklist: what must be done manually by design
printf '\n\033[1;35m=== Done. Manual steps ===\033[0m\n'
if [[ -z "${CLAUDE_CODE_USE_VERTEX:-}" ]]; then
  warn "CLAUDE_CODE_USE_VERTEX is not set in this shell."
  echo   "      If this machine uses Vertex AI, configure the env vars in your ~/.zshrc"
  echo   "      (CLAUDE_CODE_USE_VERTEX and related). The dashboard inherits them as-is."
else
  ok "CLAUDE_CODE_USE_VERTEX detected: Vertex routing is inherited automatically"
fi
dev_service_script="${INSTALL_DIR}/scripts/dev-service.sh"
dev_service_label="com.ai-multi-instance.dev"
if bash "${dev_service_script}" healthy; then
  printf '\n  1. The dashboard is already running as a service: open http://ai.local\n'
  printf '     Restart it any time with: midev (open a new terminal or: source ~/.zshrc)\n'
  if [[ "$(cat "${INSTALL_DIR}/data/dev-service-authgate" 2>/dev/null)" == "off" ]]; then
    warn "The dashboard runs from login WITHOUT a password and Caddy exposes it on your LAN."
    echo   "      Set one from the dashboard UI, or export DASHBOARD_PASSWORD in ~/.zprofile and run: midev"
  fi
elif launchctl print "gui/$(id -u)/${dev_service_label}" >/dev/null 2>&1; then
  printf '\n  1. The dev service is loaded but the dashboard is not answering yet.\n'
  printf '     Check: midev log   (restart: midev)\n'
else
  printf '\n  1. Start the dashboard:\n'
  printf '       cd %s && npm run dev\n' "${INSTALL_DIR}"
  printf '     then open http://ai.local\n'
fi
cat <<EOF

  2. On the initial screen, add the folder paths where terminals will open.
     You can open multiple instances in the same folder at once.

  The dev service (dashboard + frontend build, starts at login, restarts itself) is installed by
  this script. Skip it with AI_MULTI_INSTANCE_SKIP_SERVICE=1 (needed on every run), remove it
  with "midev uninstall". "npm run service:install" is the alternative supervised mode and
  cannot coexist with it: remove one before using the other. See README.md's Usage section.

EOF
