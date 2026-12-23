# Project: SplitRoom — Offline-First, Chat-to-Ledger Group Expense PWA

## 1. Repository Architecture (Monorepo)
- `/shared`: Single source of truth for TypeScript interfaces (`types.ts`). Always import via `@shared/types`—NEVER duplicate types in `/client` or `/server`.
- `/client`: React + TypeScript (`"strict": true`) + Vite + Vanilla CSS (Design Tokens, Grid, Flexbox) + Vitest.
- `/server`: Node.js + Express + TypeScript + PostgreSQL (Layered: routes -> middleware -> controllers -> services).

## 2. Core Product Rules (Non-Negotiable)
- **Progressive Local-First Rooms:** Users can create/use rooms locally offline immediately; Host login (Day 2) upgrades rooms to cloud-synced multi-device rooms. Rooms stay `ACTIVE` across browser closes until the Host triggers `LOCKED` ("End Trip").
- **Ghost Members & Claiming:** Anyone can add offline/lazy friends by name (`isClaimed: false`). When that friend opens the room code later, they claim their existing profile instead of creating duplicates.
- **Strict Human-in-the-Loop (HITL):** Parsing NEVER writes directly to the ledger. It always renders an inline `DraftExpenseCard` supporting `Paid by` switching and `Equal | Exact ₹` splits. Confirmed ONLY on human click.
- **Transparent Ledger:** Confirmed expenses support Edit and Delete with visible audit metadata (`editedAt`, `editedByName`, `previousAmount`). Plain non-numeric messages post as lightweight Chat Notes, never harsh errors.
- **Visual Settlement & Offline Export Only:** NEVER integrate payment gateways. Provide visual transfer cards ("A -> B: ₹X"), client-side Day-Wise PDF export (`jsPDF`), and zero-cost WhatsApp sharing (Web Share API / `wa.me` fallback).

## 3. High-Craft "Ink-on-Paper" UI Guardrails (Zero AI Slop)
- **Palette:** Warm Stone canvas (`#FAF9F6`), Crisp White surfaces (`#FFFFFF`), Hairline Borders (`#E5E7EB`), Deep Ink primary actions (`#111827`). NEVER use generic SaaS teal/mint buttons, decorative gradients, fake testimonials, or emojis.
- **Typography & Numbers:** `Inter` for UI, `JetBrains Mono` with `font-variant-numeric: tabular-nums` for currency. ALL Indian Rupee amounts MUST use `formatINR()` (`Intl.NumberFormat('en-IN')`, e.g., `₹25,150`).
- **Controls:** Vanilla CSS + `tokens.css` ONLY (no Tailwind, no inline `style={{}}`). Use `lucide-react` (`strokeWidth={1.75}`). NEVER render raw resizable `<textarea>` boxes for chat input or giant developer switches in the main header.
- **Verification Gate:** After every prompt, run `npm run lint`, `npx tsc --noEmit -p tsconfig.app.json`, `npm test`, and `npm run build` inside `/client` until all pass with zero errors.
