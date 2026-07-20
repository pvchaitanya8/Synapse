# CSS Design Token Audit — Block 14.0

**Date:** 2026-04-24  
**Auditor:** AntiGravity  
**Block:** 14.0.1 — CSS Token Compliance  

---

## Methodology

Three regex scans were run against `desktop/src/` to identify hardcoded color values:

1. **Hex literals:** `#[0-9a-fA-F]{3,8}\b` in `*.ts`, `*.tsx`, `*.css`
2. **RGB/RGBA literals:** `rgba?\([0-9]` in `*.ts`, `*.tsx`, `*.css`
3. **Tailwind color utilities:** `(bg|text|border|ring|from|to|via)-(slate|gray|zinc|...)` in `*.tsx`

---

## Scan Results

### 1. Hex Color Violations (outside `index.css`)

| Hardcoded Value | Found In (file:line) | Replacement Token |
|---|---|---|
| `#1a1a1a` | `components/ui/Toast.tsx:49` | `var(--surface-1)` |
| `#ffffff` | `components/ui/Toast.tsx:50` | ALLOWED — `#ffffff` exemption |
| `#101214` | `components/TagManager.tsx:22` | `var(--surface-0)` (dark text on bright bg) |
| `#f5f7fb` | `components/TagManager.tsx:22` | `var(--text-primary)` (light text on dark bg) |
| `#6f7cf7` | `components/TagManager.tsx:36` | `var(--accent)` |
| `#101214` | `components/Sidebar.tsx:22` | `var(--surface-0)` (dark text on bright bg) |
| `#f5f7fb` | `components/Sidebar.tsx:22` | `var(--text-primary)` (light text on dark bg) |
| `#6366f1` | `components/EventDetailPanel.tsx:6` | `var(--accent)` |
| `#22c55e` | `components/EventDetailPanel.tsx:7` | `var(--success)` |
| `#f59e0b` | `components/EventDetailPanel.tsx:8` | `var(--warning)` |
| `#ef4444` | `components/EventDetailPanel.tsx:9` | `var(--danger)` |
| `#8b5cf6` | `components/EventDetailPanel.tsx:10` | NEW token: `var(--accent-purple)` |
| `#06b6d4` | `components/EventDetailPanel.tsx:11` | NEW token: `var(--accent-cyan)` |
| `#ec4899` | `components/EventDetailPanel.tsx:12` | NEW token: `var(--accent-pink)` |
| `#f97316` | `components/EventDetailPanel.tsx:13` | NEW token: `var(--accent-orange)` |

### 2. RGB/RGBA Violations (outside `index.css`)

| Hardcoded Value | Found In (file:line) | Replacement Token |
|---|---|---|
| `rgba(0, 0, 0, 0.2)` | `screens/SettingsScreen.tsx:314` | `var(--shadow-sm)` or inline `rgba(0,0,0,0.2)` — ALLOWED (shadow, `#000000` exemption) |
| `rgba(0, 0, 0, 0.2)` | `screens/SettingsScreen.tsx:370` | ALLOWED — shadow using `#000000` |
| `rgba(0,0,0,0.6)` | `screens/SettingsScreen.tsx:552` | ALLOWED — overlay using `#000000` |
| `rgba(0, 0, 0, 0.25)` | `screens/SettingsScreen.tsx:553` | ALLOWED — shadow using `#000000` |
| `rgba(0, 0, 0, 0.1)` | `components/ui/Toast.tsx:58` | ALLOWED — shadow using `#000000` |
| `rgba(0, 0, 0, 0.06)` | `components/ui/Toast.tsx:58` | ALLOWED — shadow using `#000000` |
| `rgba(0, 0, 0, 0.08)` | `components/ModelSetupWizard.tsx:108` | ALLOWED — shadow using `#000000` |
| `rgba(0, 0, 0, 0.15)` | `components/ActionItemDetector.tsx:96` | ALLOWED — shadow using `#000000` |

### 3. Tailwind Color Utility Violations

**No violations found.** ✅ No Tailwind color utility classes (`bg-red-500`, `text-blue-400`, etc.) detected in `.tsx` files.

---

## Allowed Exceptions

Per token policy, the following are permitted and require **no remediation**:

1. **`index.css`** — All hex/rgba values are token definitions themselves.
2. **`#000000` / `#ffffff` / `#FFFFFF`** — Universal black and white are exempt outside `index.css`.
3. **SVG `fill`/`stroke` attributes** in icon/asset files.
4. **`rgba(0, 0, 0, X)`** — Box shadows using pure black at various opacities — covered by the `#000000` exemption.

---

## Required Token Additions to `index.css`

The `EventDetailPanel.tsx` color palette uses 4 hex values not mapped to existing tokens. Add to `:root` in `index.css`:

```css
/* Calendar/Event color palette */
--accent-purple: #8b5cf6;
--accent-cyan: #06b6d4;
--accent-pink: #ec4899;
--accent-orange: #f97316;
```

---

## Violations Requiring Remediation (Block 14.1+)

| Priority | File | Issue | Fix |
|---|---|---|---|
| HIGH | `EventDetailPanel.tsx:6-13` | 8 hardcoded hex colors in palette array | Replace with `var(--accent)`, `var(--success)`, etc. |
| MED | `TagManager.tsx:22` | Hardcoded contrast text colors | Use `var(--surface-0)` / `var(--text-primary)` |
| MED | `TagManager.tsx:36` | Default tag color `#6f7cf7` | Use `var(--accent)` |
| MED | `Sidebar.tsx:22` | Duplicate contrast helper with hardcoded values | Use `var(--surface-0)` / `var(--text-primary)` |
| LOW | `Toast.tsx:49` | Fallback color `#1a1a1a` after `var()` | Already uses token; fallback acceptable |

**Total violations requiring remediation: 15 instances in 4 files.**

---

## Enforcement — Pre-Commit Hook

Add the following to block future hardcoded color introductions.

### Option A: Husky pre-commit hook

Create `desktop/.husky/pre-commit`:

```bash
#!/usr/bin/env sh
. "$(dirname -- "$0")/_/husky.sh"

# Block hardcoded hex colors in source files (exclude index.css, SVGs, and #000000/#ffffff)
VIOLATIONS=$(git diff --cached --name-only --diff-filter=ACMR | \
  grep -E '\.(ts|tsx|css)$' | \
  grep -v 'index\.css' | \
  grep -v '\.svg' | \
  xargs grep -rEn '#[0-9a-fA-F]{3,8}\b' 2>/dev/null | \
  grep -v '#000000' | \
  grep -v '#ffffff' | \
  grep -v '#FFFFFF' | \
  grep -v '// token-exempt' || true)

if [ -n "$VIOLATIONS" ]; then
  echo ""
  echo "❌ Hardcoded hex color(s) detected in staged files:"
  echo "$VIOLATIONS"
  echo ""
  echo "Use var(--...) CSS design tokens instead."
  echo "If intentional, add '// token-exempt' comment on the same line."
  exit 1
fi
```

### Option B: ESLint custom rule (`.eslintrc.js` addition)

```js
// Add to desktop/.eslintrc.js rules
{
  'no-restricted-syntax': [
    'error',
    {
      selector: 'Literal[value=/^#[0-9a-fA-F]{3,8}$/]',
      message: 'Hardcoded hex color detected. Use var(--...) CSS design tokens from index.css.',
    },
  ],
}
```

> **Recommendation:** Use Option A (Husky hook) as it catches CSS files too, not just JS/TS.

---

## Summary

| Category | Count |
|---|---|
| Hex violations (non-exempt) | 15 |
| RGBA violations (non-exempt) | 0 |
| Tailwind violations | 0 |
| New tokens needed | 4 |
| Files to remediate | 4 |
