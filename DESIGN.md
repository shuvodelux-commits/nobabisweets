# Design System — Nobabi Sweets ERP (নবাবী সুইটস)

## 1. Visual Philosophy & Gemini Restraint Rules
Nobabi Sweets ERP pairs **Cal.com's** structured hairline geometry with **gemini.google.com's** calm, minimal-color pure-white workspace:
- **95%+ Neutral Canvas:** Pure `#ffffff` page and card surfaces paired with `#f8f9fa` subtle table/rail tints and `1px solid #e5e7eb` hairline dividers.
- **Single Subtle Pink Accent (`#be185d`):** Used sparingly (< 5% of screen area) — reserved strictly for primary submit actions (`.btn-primary`), active navigation highlight (`#fdf2f6` fill + `#be185d` text), active tab underline (`2px solid #be185d`), and input focus rings.
- **Zero AI-Slop Decoration:** No pink page backgrounds, no multi-stop gradients, no heavy drop shadows, no thick `4px` colored borders on cards, and no pill (`9999px`) buttons on forms or table rows.

## 2. Color Tokens
| Token | Value | Usage |
| :--- | :--- | :--- |
| `--color-bg` / `--color-surface` | `#ffffff` | Primary viewport, cards, modals, inputs |
| `--color-surface-subtle` | `#f8f9fa` | Table headers, secondary panels, subtle hover |
| `--color-border` | `#e5e7eb` | `1px` hairline card, table, and divider borders |
| `--color-border-strong` | `#dadce0` | Form inputs, secondary buttons |
| `--color-text` | `#1f1f1f` | Headings, KPI numbers, primary table cells |
| `--color-text-secondary` | `#444746` | Standard table body, navigation labels |
| `--color-text-muted` | `#5f6368` | Bangla helper hints (`.bn-hint`), timestamps |
| `--color-primary` | `#be185d` | Primary CTA fill, active tab underline, focus ring |
| `--color-primary-dark` | `#9d174d` | Primary CTA hover |
| `--color-primary-light` | `#fdf2f6` | Whisper tint for active nav item & brand mark |
| `--color-success` / `-light` | `#137333` / `#e6f4ea` | Positive badges (`Paid`, `Active`, `Balanced (0)`) |
| `--color-warning` / `-light` | `#b06000` / `#fef7e0` | Warning badges (`Partial`, `Low`, `Shop`) |
| `--color-danger` / `-light` | `#c5221f` / `#fce8e6` | Destructive actions & damage/due badges |

## 3. Typography & Bilingual Hierarchy
- **Font Family:** `'Inter', 'Noto Sans Bengali', -apple-system, BlinkMacSystemFont, sans-serif`
- **Page Heading:** `20px`, weight `600`, tracking `-0.02em`, `#1f1f1f`
- **Card / Section Heading:** `14px`, weight `600`, `#1f1f1f`
- **Body & Table Cells:** `13px`, weight `400` (`500` for totals), line-height `1.45`
- **Table Column Headers:** `11.5px`, weight `500`, `#5f6368` on `#f8f9fa`
- **Bangla Helper Subtitles (`.bn-hint`):** `11px`, weight `400`, `#5f6368`
- **Numeric Alignment:** `font-variant-numeric: tabular-nums` enforced on `.num`, `.stat-value`, and `.totals-row .v`.

## 4. Component Geometry & Motion
- **Buttons:** `8px` radius (`6px` for `.btn-sm`), `0` shadow. Primary uses `#be185d` fill; secondary uses `#ffffff` + `1px solid #dadce0`; danger uses crisp `#c5221f` outline/tint (`#fce8e6` on hover).
- **Cards & Stat KPIs:** `#ffffff` fill, `1px solid #e5e7eb`, `12px` radius, `box-shadow: none`.
- **Tabs:** Clean `1px solid #e5e7eb` bottom rail with `2px solid #be185d` active underline (no filled tab blocks).
- **Badges:** Compact `9999px` pills reserved exclusively for inline status indicators.
- **Motion:** Standardized CSS tokens (`--duration-fast: 100ms` to `--duration-page: 400ms`, `--ease-standard`, `--ease-enter`, `--ease-exit`, `--stagger-delay: 30ms`).
