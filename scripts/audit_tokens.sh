#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────────────
# INV-1: CSS Token Enforcement Audit
# ──────────────────────────────────────────────────────────────────────
# Usage: bash scripts/audit_tokens.sh [path — default: ./desktop/src]
#
# Scans TypeScript/TSX/JSX files for hardcoded color values that should
# use CSS custom properties (var(--token-name)) instead.
#
# Exceptions:
#   Documented in docs/audits/audit_exceptions.txt.  Each non-comment,
#   non-empty line has the format:
#     <filename_fragment>:<match_fragment>:<REASON_CODE>
#   A violation line is suppressed if it matches BOTH the filename AND
#   the match fragment.  This prevents accidental suppression of new
#   violations in the same file.
#
# Mobile (React Native):
#   React Native uses StyleSheet.create() with direct hex colors — CSS
#   custom properties are not available.  Mobile uses a separate color
#   constant system.  The audit runs but bracket-hex checks (Tailwind)
#   are skipped for mobile/src since RN doesn't use Tailwind.
#
# Exit codes:
#   0 — zero violations (all checks pass)
#   1 — one or more violations found
# ──────────────────────────────────────────────────────────────────────

SRC="${1:-./desktop/src}"
FAIL=0
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'

echo -e "${CYAN}══════════════════════════════════════════════${NC}"
echo -e "${CYAN}  INV-1: CSS Token Audit  |  ${SRC}${NC}"
echo -e "${CYAN}══════════════════════════════════════════════${NC}"

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$DIR/.." && pwd)"
EXCEPTIONS_FILE="$ROOT/docs/audits/audit_exceptions.txt"

# ── Load exception patterns into arrays for O(1)-ish filtering ────────
FILE_FRAGS=()
MATCH_FRAGS=()
if [ -f "$EXCEPTIONS_FILE" ]; then
  while IFS= read -r RULE; do
    [[ "$RULE" =~ ^#.*$ || -z "$RULE" ]] && continue
    FILE_FRAGS+=("$(echo "$RULE" | cut -d: -f1)")
    MATCH_FRAGS+=("$(echo "$RULE" | cut -d: -f2)")
  done < "$EXCEPTIONS_FILE"
fi

filter_line() {
  local LINE="$1"
  for i in "${!FILE_FRAGS[@]}"; do
    if [[ "$LINE" == *"${FILE_FRAGS[$i]}"* ]] && [[ "$LINE" == *"${MATCH_FRAGS[$i]}"* ]]; then
      return 1  # Suppressed
    fi
  done
  return 0  # Not suppressed
}

chk() {
  local LABEL="$1" PAT="$2"
  echo -e "\n${YELLOW}[${LABEL}]${NC}"

  local RAW
  RAW=$(grep -rn --include="*.tsx" --include="*.ts" --include="*.jsx" -E "$PAT" "$SRC" 2>/dev/null || true)

  if [ -z "$RAW" ]; then
    echo -e "  ${GREEN}Clean${NC}"
    return
  fi

  local FILTERED="" EXEMPTED=0 TOTAL=0
  while IFS= read -r VLINE; do
    TOTAL=$((TOTAL + 1))
    if filter_line "$VLINE"; then
      FILTERED="${FILTERED}${VLINE}"$'\n'
    else
      EXEMPTED=$((EXEMPTED + 1))
    fi
  done <<< "$RAW"

  # Remove trailing newline
  FILTERED="${FILTERED%$'\n'}"

  if [ -n "$FILTERED" ]; then
    echo -e "${RED}${FILTERED}${NC}"
    local COUNT
    COUNT=$(echo "$FILTERED" | wc -l)
    FAIL=$((FAIL + COUNT))
    if [ "$EXEMPTED" -gt 0 ]; then
      echo -e "  ${CYAN}(${EXEMPTED} exempted)${NC}"
    fi
  else
    echo -e "  ${GREEN}Clean${NC} (${EXEMPTED} exempted)"
  fi
}

# ── Checks ────────────────────────────────────────────────────────────
chk "Hardcoded hex colors"          '#[0-9a-fA-F]{3,8}[^-a-fA-F0-9]'
chk "Hardcoded rgb/rgba/hsl"        '(rgba?|hsl)\([0-9]'
chk "Tailwind color utilities"      '"[^"]*(bg|text|border|ring)-(red|blue|green|yellow|purple|pink|gray|slate|teal|cyan|amber|orange|indigo|violet)-[0-9]'
chk "Inline color without var()"    "color:\s*['\"](?!var)"

# Tailwind bracket-hex checks — only for web codebases (skip mobile/src)
if [[ "$SRC" != *"mobile"* ]]; then
  chk "Tailwind bracket-hex (text)"    'text-\[#[0-9a-fA-F]'
  chk "Tailwind bracket-hex (bg)"      'bg-\[#[0-9a-fA-F]'
  chk "Tailwind bracket-hex (border)"  'border-\[#[0-9a-fA-F]'
else
  echo -e "\n${YELLOW}[Tailwind bracket-hex checks]${NC}"
  echo -e "  ${CYAN}Skipped — React Native does not use Tailwind${NC}"
fi

# ── Summary ───────────────────────────────────────────────────────────
echo -e "\n${CYAN}══════════════════════════════════════════════${NC}"
[ "$FAIL" -eq 0 ] \
  && echo -e "  ${GREEN}INV-1 PASS — Zero violations${NC}" \
  || echo -e "  ${RED}INV-1 FAIL — ${FAIL} violation(s) — fix before block approval${NC}"
echo -e "${CYAN}══════════════════════════════════════════════${NC}"
exit $([ "$FAIL" -eq 0 ] && echo 0 || echo 1)
