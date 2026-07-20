#!/usr/bin/env bash
# INV-6: Hidden Feature Compliance
# Usage: bash scripts/audit_inv6.sh

SRC="./desktop/src"
FAIL=0
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'

echo -e "${CYAN}══════════════════════════════════════════════${NC}"
echo -e "${CYAN}  INV-6: Hidden Feature Audit${NC}"
echo -e "${CYAN}══════════════════════════════════════════════${NC}"

chk() {
  local LABEL="$1" PAT="$2"
  echo -e "\n${YELLOW}[${LABEL}]${NC}"
  R=$(grep -rn --include="*.tsx" --include="*.ts" -E "$PAT" "$SRC" 2>/dev/null \
    | grep -v "Placeholder\|// hidden\|// banned" || true)
  if [ -n "$R" ]; then echo -e "${RED}${R}${NC}"; FAIL=$((FAIL+1)); else echo -e "  ${GREEN}Clean${NC}"; fi
}

chk "Routines (must be ComingSoonPlaceholder only)"       "RoutinesView|<Routines[^P]|route.*[Rr]outines"
chk "Health Stats / Robot (must be FuturePlaceholder)"    "HealthStats[^P]|RobotWidget|<Robot[^P]"
chk "Inventory / Plugin System (fully hidden)"            "InventoryView|PluginSystem|<Inventory|<Plugin[SP]"
chk "Music Player (fully hidden)"                         "MusicPlayer|<MusicWidget|NowPlaying|musicPlayer"

echo -e "\n${CYAN}══════════════════════════════════════════════${NC}"
[ "$FAIL" -eq 0 ] \
  && echo -e "  ${GREEN}INV-6 PASS — All banned features correctly hidden${NC}" \
  || echo -e "  ${RED}INV-6 FAIL — ${FAIL} banned feature(s) found in render tree${NC}"
echo -e "${CYAN}══════════════════════════════════════════════${NC}"
exit $([ "$FAIL" -eq 0 ] && echo 0 || echo 1)
