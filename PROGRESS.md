# PROGRESS

## Phase 1 — Foundation and import (done, awaiting approval)

### Done
- Repo and tooling: Astro 7.5.2, `@astrojs/cloudflare` 14.4.11, React integration, Tailwind 4, TypeScript 6 strict, Hono 5, Drizzle ORM 0.45.4, D1 migrations, Zod, Vitest, ESLint, Wrangler 4.176, pnpm.
- `wrangler.jsonc` with D1 `DB` (local placeholder id), R2 `IMAGES`, assets binding `ASSETS`, Worker vars and `main: ./src/worker.ts`.
- Worker entry `src/worker.ts`: Hono with `cf()` from `@astrojs/cloudflare/hono`, `/api` routes, `notFound()`, `actions()`, `middleware()`, `pages()`. Verified in `astro dev` and `astro preview`:
  - `GET /api/health` -> `200 {"ok":true,"service":"bathware-store","environment":"development","database":"ok"}`
  - `GET /` -> `200`
  - `GET /nope` -> `404` with the custom "Page not found" page
- Astro config is `output: 'server'` (required for the Cloudflare adapter Worker build) with `export const prerender = true` on `index.astro` and `404.astro`; catalogue pages opt into prerendering the same way. `session: false`, `imageService: 'passthrough'`.
- D1 schema (`src/lib/db/schema.ts`) and migration `migrations/0000_reflective_morgan_stark.sql` for `brands`, `categories`, `products`, `variants`, `images`, `orders`, `order_items`, `import_runs`. Money is integer paise. **Deviation from PLAN:** `variants.mrp_paise` is nullable (`CHECK mrp_paise IS NULL OR mrp_paise > 0`) so blank-price rows import unpublished with no invented price; PLAN.md updated.
- Improved extractor output is in `data/raw/` (1,280 rows, 1,268 images); baseline kept in `data/baseline/`; comparison in `reports/extraction-report.json`.
- Editable mappings: `data/mappings/categories.json` (90 source categories -> 6 targets, 12 medium-confidence flagged) and `data/mappings/finishes.json` (20 canonical codes, swatches, neutral fallback).
- Importer library: `src/lib/config.ts`, `money.ts`, `slug.ts`, `title.ts`, `flags.ts`, `mappings.ts`, `import/csv.ts`, `import/plan.ts`, `import/run.ts`, `import/migrations.ts`; CLI `scripts/import-catalogue.ts`.
- Local D1 import run (`pnpm import:report`) and `reports/import-report.json`:
  - 1,280 input rows -> 1,280 products, 1,280 variants, 1,268 images, 0 duplicate codes, 0 warnings.
  - Published 919 (224 clean, 695 low-res-photo only); unpublished 361 (261 priced rows with a blocking flag, 100 blank-price rows, all of which also carry a flag).
  - Prices: 1,180 with MRP, 100 blank MRP, 0 selling prices; blank selling price = MRP; stock ignored (no stock column in schema).
  - Images: 242 hero, 1,026 cutout, 12 missing; 1,025 under 400px, 243 at 400px+; width 24–3,168px, median 157px.
  - Categories: basins 701, faucets 287, drains-accessories 138, toilets 78, showers 71, kitchen 5; 1,208 high-confidence and 72 medium-confidence products across 12 flagged source categories.
  - Finishes: 218 none, 746 canonical, 300 raw, 16 conflicts (raw text contradicts code; kept raw text + neutral swatch, listed in report).
  - Baseline: published 903 -> 919 (+16); 18 newly published, 2 newly unpublished (`SC-4012-RG`, `SC-9715`), explained in `reports/extraction-report.json` and `PLAN.md`.
- Re-import idempotency verified against local D1: first import inserted 1,280; repeat runs `inserted=0 updated=0 unchanged=1280 stale=0`; DB counts 1,280 products / 1,280 variants / 1,268 images.
- Tests (28 passing, 3 files):
  - `tests/unit/import-core.test.ts`: money/paise, flags and publish rule, slugs/codes/sizes/titles, CSV parser, mappings/finish resolution, plan rules (blank price, non-low-res flags, low-res only, blank selling price = MRP, stock ignored, duplicates merge, unknown category rejected), real-catalogue counts, baseline delta.
  - `tests/unit/importer-db.test.ts`: local D1 via Wrangler `getPlatformProxy`; first import, re-import no duplicates, in-place update preserves `available`, full 1,280-row import twice, schema has no stock column, spot checks.
  - `tests/unit/config.test.ts`: defaults, env parsing, WhatsApp normalization, validation errors, public/secret separation.
- Checks passing: `pnpm typecheck`, `pnpm lint`, `pnpm test` (28/28), `pnpm build`, `astro check` (0 errors, 0 warnings, 1 deprecation hint fixed), and live checks via `pnpm dev` and `pnpm preview` (`/api/health`, `/`, `/nope`).

## Phase 2 — Design system (done)

### Done
- Design tokens CSS: `src/styles/tokens.css` with warm off-white (`#faf8f5`), near-black ink (`#18181b`), deep brass accent (`#b8860b`), spacing scale (8-based), radius rule (sm/md/full), button style, tabular price figures, 5 text sizes, finish swatch tokens
- `src/styles/global.css` imports tokens with `@tailwind base/components/utilities` and adds `.numeric-tabular` utility
- Styleguide page: `src/pages/styleguide.astro` demonstrating:
  - Color tokens grid (ground, ink, action, muted)
  - Spacing scale grid (1px to 16px)
  - Radius rule (sm/md/full)
  - Type scale (5 sizes via `data-text-size` attribute)
  - Finish swatches grid with clickable swatches
  - Product cards with real imported products (title, category, finish, price, Add to cart / Check availability)
  - Quantity stepper component
  - States: available, unavailable, loading, empty, error, offline, order not saved, WhatsApp did not open
  - Responsive breakpoints note (360, 390, 768, 1280, 1920)
  - Touch target and input size compliance
- Playwright configured (`playwright.config.ts`) with viewport screenshots at 360, 768, 1280px
- Screenshots captured: `reports/screenshots/styleguide-360.png`, `styleguide-768.png`, `styleguide-1280.png`
- All checks passing: `pnpm typecheck`, `pnpm lint`, `pnpm test` (28/28), `pnpm build`, `astro check` (0 errors, 0 warnings, 0 hints)
- Pre-rendered styleguide page at `/styleguide`

### Self-critique against AGENTS.md section 5
- Fixed: state marks used emoji (✓, —, …, ○, !, ↯, ↗) which AGENTS.md §5 bans as "emoji as icons". Replaced with CSS-drawn geometric marks in `src/styles/global.css`.
- Confirmed compliant: one ground/ink/action colour, tokens defined once, self-hosted variable font (Instrument Sans), five text sizes, tabular price figures, 8-based spacing, sm/md/full radius, one button style, left-aligned, generous space, real images, plain copy.
- Confirmed compliant: no purple/blue gradients, glassmorphism, glowing blobs, pill badges above headings, centred hero with two buttons, fake stats, lorem ipsum, stock phrases, card shadows everywhere, scroll hijacking, intro loaders, autoplay carousels.
- Confirmed compliant: touch targets 44px+, inputs 16px, `100dvh`, reduced-motion respected, hover never the only interaction.

## Phase 3 — Catalogue (done)

### Done
- Build-time data export script: `scripts/export-catalogue.ts` — queries local D1, exports `src/data/catalogue/catalogue.json` + per-category JSON + `finishes.json`, copies 919 product images to `public/images/products/`
- Worker API route: `GET /api/catalogue/availability` — live price/availability revalidation for variant IDs (server calculates from D1, never trusts client prices)
- Components:
  - `src/components/ProductCard.astro` — product card with image, title, finish, price, Add/Check availability
  - `src/components/FinishSwatches.astro` — finish swatch selector with instant client-side updates (photo, price, code, URL)
  - `src/components/CategoryNav.astro` — thumb-reachable horizontal category navigation
- Pages (all pre-rendered):
  - `/` — Home: hero, category nav, featured products from each category
  - `/c/[category]` — Category listing: product grid, filters (finish, size, price) in URL, filters panel, back-button restores state
  - `/p/[slug]` — Product page: hero/cutout image, finish swatches, live price/availability revalidation, Add to cart / Check availability
  - `/search` — Search page: search form (code, title, category, finish), results grid
- `getStaticPaths` for all dynamic routes (919 product pages + 6 category pages)
- Playwright screenshots: 18 tests passing at 360/768/1280px for home, categories, product, search, styleguide
- All checks passing: `pnpm typecheck`, `pnpm lint`, `pnpm test` (28/28), `pnpm build`, `astro check` (0 errors, 0 warnings, 0 hints)

### Phase 3.5 — Redesign: sharp, minimal, editorial showroom (done)

### Done
- Impeccable installed (project-scoped, OpenCode provider) with design hooks enabled; telemetry on
- `PRODUCT.md` written — captures Bath Studio product truth (users, purpose, positioning, constraints, principles, accessibility)
- Concept-seed ran (mode: persuade, scope: direction) — assigned direction from grounded list; all 6 challengers were inappropriate for bathware (labanotation, festival flyers, fluid ink, teletext, jacquard, bioluminescent), so user's "minimal and sharp, no curved edges" constraint effectively pinned the direction
- Design tokens rewritten: zero border-radius anywhere (`--radius: 0`), sharp corners only, removed all hover motion from base definitions, finish swatches as sharp squares, minimal typography with tight tracking
- `global.css` rewritten — no shadows, no glow, no glass, no curves, sharp rectangular components throughout
- All components rebuilt sharp: `ProductCard`, `CategoryNav`, `FinishSwatches` (zero radius, hairline borders)
- All pages redesigned sharp: `/` home, `/c/[category]`, `/p/[slug]`, `/search` — sharp hero, sharp category nav, sharp product gallery, sharp actions
- `Base.astro` — skip-to-content link for keyboard/screen-reader users, sharp focus styles
- Replaced unicode glyph placeholder icons with SVG
- All checks pass: `pnpm typecheck`, `pnpm lint`, `pnpm test` (28/28), `pnpm build`, `astro check` (0 errors, 0 warnings, 0 hints)
- Playwright: 8/8 pages load at 360px and 1280px (`redesign-home`, `redesign-category-basins`, `redesign-product-sc-9815-blm`, `redesign-search`)
- Impeccable detect: 2 warnings (Instrument Sans flagged as overused font — user approved font changes)

### Phase 3.6 — Redesign pass 2: shell, product pages, ink/pine palette (done, awaiting approval)

### Done
- Accent changed from brass to monochrome ink actions (`#171614`) with one deep pine accent (`#1f3d35`) for selection/focus. Full palette, type scale and spacing documented in `DESIGN.md` and `/styleguide`.
- `.shell` container (`78rem` max, responsive gutters) added to every page; header, hero, grids, category bar and footer now share its edges instead of sitting flush to the viewport.
- Home rebuilt: two-column hero with real product photo, six-category index, eight representative featured fittings, three-step ordering explanation.
- Category pages rebuilt: 24-per-page "Load more", client-side finish/size/price filters in the URL with `popstate` restore, family-aware filter counts, empty state, and a focus-trapped bottom sheet below 1024px.
- Product pages: real finish grid (square chips, current finish label), quantity stepper, availability-aware Add / Check availability, honest details table (updates with finish), WhatsApp enquiry link prefilled with code and URL, SEO/canonical/OG tags. Finish picker updates code, price, details, image, WhatsApp link and URL.
- Search page: fully client-side over an inline compact index (919 products, ~30KB gzipped page), tolerant of `sc 1102` / `SC-1102`, category filter, Load more.
- Fixed card image bug: images were resolving to intrinsic height inside a grid track (overflowing the 4:3 frame); media frames are now positioned 4:3 boxes with centered, natural-width-capped images.
- 404, footer and header rebuilt; old "UI inventory" header link removed.
- Removed all border radius; hover styles gated to fine pointers; dev toolbar disabled so captures are clean.
- Tests: `tests/e2e/redesign-verify.test.ts` (28 screenshot tests at 360/390/768/1280/1920 incl. no-horizontal-overflow assertions) and `tests/e2e/redesign-interactions.test.ts` (8 tests: nav/menu, filters, price reload, empty state, mobile sheet focus/Escape/apply, search codes, finish picker). All pass.
- Checks: `pnpm typecheck`, `pnpm lint`, `pnpm check` (0 errors), `pnpm test` (28/28), `pnpm build`, full Playwright suite (54 tests). Impeccable detect: only the known Instrument Sans "overused font" warnings.
- Known gap for Phase 4: Add buttons are rendered but inert until the cart phase.

### Next
- Phase 4 — Cart and WhatsApp checkout: cart bottom sheet/drawer, sticky bottom cart bar, checkout form, order saving, idempotency, price-change confirmation, confirmation page, WhatsApp handoff, order page with OG preview.
- Requires Cloudflare account + `STORE_WHATSAPP` for staging URL.

### Open questions / confirmations needed
1. `STORE_NAME`: resolved to "Bath Studio" (`.env`, `.env.example`, `config.ts` default and `wrangler.jsonc` vars all use "Bath Studio").
2. Real `STORE_WHATSAPP` number (E.164 digits). Development uses placeholder `910000000000`; needed before Phase 4.
3. Review `data/mappings/categories.json` (especially 12 medium-confidence entries) and `data/mappings/finishes.json`.
4. Review the 16 finish conflicts in `reports/import-report.json` (`finishes.conflicts`).
5. Cloudflare account and staging `*.workers.dev` URL needed before Phase 4; `wrangler.jsonc` D1 `database_id` is a local placeholder until then.
6. Confirmed: 100 blank-price rows stay unpublished until prices are entered manually.
7. Confirmed: `variants.mrp_paise` nullable to represent those 100 blank-price rows honestly.
