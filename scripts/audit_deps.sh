#!/usr/bin/env bash
# Dependency mapper — run before any teardown
# Usage: bash scripts/audit_deps.sh ComponentName

COMP="${1:-}"
SRC="./desktop/src"
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'

[ -z "$COMP" ] && echo -e "${RED}Usage: $0 ComponentName${NC}" && exit 1

echo -e "${CYAN}══════════════════════════════════════════════${NC}"
echo -e "${CYAN}  Dependency Map: ${COMP}${NC}"
echo -e "${CYAN}══════════════════════════════════════════════${NC}"

FILE=$(find "$SRC" -name "${COMP}.tsx" -o -name "${COMP}.ts" 2>/dev/null | head -1)
echo -e "\n${YELLOW}[FILE]${NC}"; echo "${FILE:-  Not found in ${SRC}}"

echo -e "\n${YELLOW}[IMPORTS — what ${COMP} depends on]${NC}"
[ -n "$FILE" ] && grep -E "^import" "$FILE" 2>/dev/null || echo "  n/a"

echo -e "\n${YELLOW}[IMPORTED BY — consumers that will break]${NC}"
CONS=$(grep -rln --include="*.tsx" --include="*.ts" \
  -E "from.*['\"].*${COMP}['\"]" "$SRC" 2>/dev/null || true)
[ -n "$CONS" ] && echo "$CONS" || echo -e "  ${GREEN}None — safe to tear down${NC}"

echo -e "\n${YELLOW}[ZUSTAND STORES USED]${NC}"
[ -n "$FILE" ] && grep -oE "use[A-Z][a-zA-Z]*Store" "$FILE" 2>/dev/null | sort -u || echo "  None"

echo -e "\n${YELLOW}[IPC invoke() CALLS — must have Rust handlers]${NC}"
[ -n "$FILE" ] && grep -oE "invoke\('[^']+'" "$FILE" 2>/dev/null || echo "  None"

COUNT=$([ -n "$CONS" ] && echo "$CONS" | grep -c . || echo 0)
echo -e "\n${CYAN}══════════════════════════════════════════════${NC}"
[ "$COUNT" -gt 0 ] \
  && echo -e "  ${RED}TEARDOWN RISK: ${COUNT} consumer(s) — create stub before proceeding${NC}" \
  || echo -e "  ${GREEN}TEARDOWN SAFE: No consumers${NC}"
echo -e "${CYAN}══════════════════════════════════════════════${NC}"
