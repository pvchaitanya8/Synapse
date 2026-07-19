#!/usr/bin/env bash
# Master audit gate — run before approving any block
# Usage: bash scripts/audit_full.sh
#
# Runs every full-stack check Zenith requires before issuing GREEN:
#   - INV-1 (CSS tokens) and INV-6 (route guard / hidden features) static checks
#   - Desktop TypeScript typecheck
#   - Mobile TypeScript typecheck
#   - Rust src-tauri compile check + unit tests
#   - Backend pytest

RED='\033[0;31m'; GREEN='\033[0;32m'; CYAN='\033[0;36m'; YELLOW='\033[0;33m'; BOLD='\033[1m'; NC='\033[0m'
PASS=0; FAIL=0; SKIP=0
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$DIR/.." && pwd)"

# Resolve the active phase from master_roadmap.md so the banner doesn't go stale.
ACTIVE_PHASE="$(grep -m1 '^- \[ \]' "$ROOT/docs/roadmap/master_roadmap.md" 2>/dev/null \
  | sed -E 's/^- \[ \] \*\*([^*:]+).*$/\1/')"
if [ -z "$ACTIVE_PHASE" ]; then ACTIVE_PHASE="Active Phase"; fi

run() {
  local NAME="$1"; shift
  echo -e "\n${CYAN}▶ ${NAME}${NC}"
  if "$@" 2>&1; then
    PASS=$((PASS+1)); echo -e "${GREEN}✓ PASS${NC}"
  else
    FAIL=$((FAIL+1)); echo -e "${RED}✗ FAIL${NC}"
  fi
}

# Run a check only if the target path exists; otherwise skip with a notice.
# Useful for mobile / cargo test where the toolchain may not always be available.
run_if() {
  local NAME="$1"; local GUARD="$2"; shift 2
  if [ ! -e "$GUARD" ]; then
    SKIP=$((SKIP+1)); echo -e "\n${YELLOW}▶ ${NAME} — SKIPPED (path '$GUARD' not found)${NC}"
    return
  fi
  run "$NAME" "$@"
}

echo -e "${BOLD}${CYAN}"
echo "╔══════════════════════════════════════════════╗"
printf "║   Synapse %-34s ║\n" "$ACTIVE_PHASE — Full Audit Gate"
echo "╚══════════════════════════════════════════════╝"
echo -e "${NC}"

run    "INV-1: CSS Token Mandate"        bash "$DIR/audit_tokens.sh"
run_if "INV-1: CSS Tokens — mobile"     "$ROOT/mobile/src" \
       bash "$DIR/audit_tokens.sh" "$ROOT/mobile/src"
run    "INV-6: Hidden Features"          bash "$DIR/audit_inv6.sh"
run    "TypeScript — desktop"            bash -c "cd '$ROOT/desktop' && npx tsc --noEmit"
run_if "TypeScript — mobile"             "$ROOT/mobile/tsconfig.json" \
       bash -c "cd '$ROOT/mobile' && npx tsc --noEmit"
run    "Rust — src-tauri (cargo check)"  bash -c "cd '$ROOT/desktop/src-tauri' && cargo check"
run_if "Rust — src-tauri (cargo test)"   "$ROOT/desktop/src-tauri/Cargo.toml" \
       bash -c "cd '$ROOT/desktop/src-tauri' && cargo test --no-fail-fast"
run_if "Backend — pytest"                "$ROOT/backend/pytest.ini" \
       bash -c "cd '$ROOT/backend' && pytest -q"

echo -e "\n${CYAN}══════════════════════════════════════════════${NC}"
echo -e "  ${GREEN}PASS: ${PASS}${NC}  |  ${RED}FAIL: ${FAIL}${NC}  |  ${YELLOW}SKIP: ${SKIP}${NC}"
if [ "$FAIL" -eq 0 ]; then
  echo -e "  ${GREEN}${BOLD}ALL CHECKS PASSED — Block approved for merge${NC}"
else
  echo -e "  ${RED}${BOLD}GATE FAILED — ${FAIL} check(s) must be fixed${NC}"
fi
echo -e "${CYAN}══════════════════════════════════════════════${NC}"
exit $([ "$FAIL" -eq 0 ] && echo 0 || echo 1)
