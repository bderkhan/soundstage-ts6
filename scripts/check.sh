#!/usr/bin/env bash
# Fast gate before a commit or PR: syntax, privacy guard and the quick script
# tests. Works in a fresh clone, in a git worktree and in CI. Runs every
# check, ends with a list of what failed, and exits 1 if anything did.
#   bash scripts/check.sh
# Slow checks stay in CI and packaging: the Electron smoke test
# (scripts/smoke.cjs), the Windows and Linux packages, and the privacy guard
# on their app.asar.
set -u
cd "$(dirname "$0")/.." || exit 1
root=$(git rev-parse --show-toplevel 2>/dev/null) || { echo "check.sh: run this inside a git checkout of the repo" >&2; exit 1; }
cd "$root" || exit 1

failed=()
step() { # step <name> <command...>
  local name=$1 code=0
  shift
  printf '\n== %s\n' "$name"
  "$@" || code=$?
  if [ "$code" -eq 0 ]; then echo "-- ok: $name"; else echo "-- FAIL: $name (exit $code)"; failed+=("$name"); fi
}
linux=false
[ "$(uname -s)" = Linux ] && linux=true

# Files git would commit: tracked plus untracked, minus ignored and deleted.
committable() { # committable [pathspec...] -> NUL-separated paths
  git ls-files -z --cached --others --exclude-standard -- "$@" |
    while IFS= read -r -d '' f; do [ -f "$f" ] && printf '%s\0' "$f"; done
}

# Dependencies only when missing (a fresh clone). --ignore-scripts skips the
# Electron download, which none of these checks need.
if [ ! -d node_modules/@electron/asar ]; then
  echo "check.sh: node_modules missing, running npm ci --ignore-scripts"
  npm ci --ignore-scripts --no-audit --no-fund || { echo "check.sh: npm ci failed" >&2; exit 1; }
fi

syntax() {
  committable '*.js' '*.mjs' '*.cjs' ':!:vendor/**' ':!:**/vendor/**' | xargs -0 -r -n 1 -P 8 node --check
}

# The self-test also scans the whole checkout for private paths. It runs on a
# copy of the committable files, because ignored local files (node_modules,
# release/, a local .claude/) can never reach a commit without -f, and in a
# worktree .git is a pointer file that names this machine's home path. The
# real repository is still checked with --git and --staged through
# PRIVACY_GUARD_PUBLIC_REPO, and a forced add is caught by --staged in the
# pre-commit hook.
guard_selftest() {
  local snap modules code=0
  snap=$(mktemp -d "${TMPDIR:-/tmp}/soundstage-check.XXXXXX") || return 1
  committable | tar --null -T - -cf - | tar -xf - -C "$snap" || { rm -rf "$snap"; return 1; }
  modules=$(cd node_modules && pwd -P)
  [ -e "$snap/node_modules" ] || ln -s "$modules" "$snap/node_modules"
  echo "self-test on a copy of $(find "$snap" -type f | wc -l | tr -d ' ') committable files; real repo: $root"
  PRIVACY_GUARD_PUBLIC_REPO="$root" node "$snap/scripts/test-privacy-guard.cjs" || code=$?
  rm -rf "$snap"
  return "$code"
}

step "syntax (node --check)" syntax
step "privacy guard --git" node scripts/privacy-guard.cjs --git
step "privacy guard self-test" guard_selftest
step "settings search" node scripts/test-settings-search.cjs
step "no one-edge stripes in ui CSS" bash scripts/no-left-bars.sh ui
if $linux; then
  step "Wayland GlobalShortcuts D-Bus client" node scripts/test-dbus-portal.cjs
  # A Windows checkout may convert line endings, so the pinned digests are Linux-only.
  for v in fastenhancer mediabunny stretch clip-ears; do
    step "vendored $v matches its pins" node "scripts/vendor-$v.mjs" --check
  done
else
  printf '\n== skipped on %s: D-Bus portal test and vendored --check (Linux only)\n' "$(uname -s)"
fi

echo
if [ "${#failed[@]}" -gt 0 ]; then
  echo "check.sh: ${#failed[@]} failed:"
  printf '  - %s\n' "${failed[@]}"
  exit 1
fi
echo "check.sh: all checks passed"
