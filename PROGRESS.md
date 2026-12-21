# PROGRESS

## Phase 1 — Foundation and import (done, awaiting approval)

### Done
- Repo and tooling: Astro 7.5.2, `@astrojs/cloudflare` 14.4.11, React integration, Tailwind 4, TypeScript 6 strict, Hono 5, Drizzle ORM 0.45.4, D1 migrations, Zod, Vitest, ESLint, Wrangler 4.176, pnpm.
- `wrangler.jsonc` with D1 `DB` (local placeholder id), R2 `IMAGES`, assets binding `ASSETS`, Worker vars and `main: ./src/worker.ts`.
- Worker entry `src/worker.ts`: Hono with `cf()` from `@astrojs/cloudflare/hono`, `/api` routes, `notFound()`, `actions()`, `middleware()`, `pages()`. Verified in `astro dev` and `astro preview`:
  - `GET /api/health` -> `200 {"ok":true,"service":"bathware-store","environment":"development","database":"ok"}`
  - `GET /` -> `200`
  - `GET /nope` -> `404` with the custom "Page not found" page
- Astro config is `output: 'server'` (required for the Cloudflare adapter Worker build) with `export const prerender = true` on `index.astro` and `404.astro`; catalogue pages will opt into prerendering the same way in Phase 3. `session: false`, `imageService: 'passthrough'`.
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

### Next
- Phase 2 — design system: tokens (warm off-white, near-black ink, deep brass accent), one self-hosted variable font, at most five text sizes, spacing/radius/button rules, components, all UI states, `/styleguide` with real products, Playwright screenshots at 360/768/1280, fix and stop for approval.
- Before Phase 3, decide whether the 16 finish conflicts and 12 medium-confidence category mappings should be corrected in the editable mapping files.

### Open questions / confirmations needed
1. Exact spelling of `STORE_NAME`: "Bath Sudio" (as written) or "Bath Studio"? Development currently uses "Bath Sudio".
2. Real `STORE_WHATSAPP` number (E.164 digits). Development uses placeholder `910000000000`; needed before Phase 4.
3. Review `data/mappings/categories.json` (especially 12 medium-confidence entries: Pull-Out Faucet, Jet Spray, Wall-Mounted Movable Sink Cock, Pull-Out Mixer With ARO Connection, Bathtub Standing Faucet with Telephone Shower, Two Function Bathroom Diverter Concept, Drinking Water ARO Tap, Hand Dryer, Bath Chair, Table Mounted Swan Neck, Digital Faucet with Kitchen Sink (S.S 304), WUDU Basin) and `data/mappings/finishes.json`.
4. Review the 16 finish conflicts in `reports/import-report.json` (`finishes.conflicts`), where raw finish text and finish code disagree; importer currently keeps raw text and neutral swatch instead of guessing.
5. Cloudflare account and staging `*.workers.dev` URL needed before Phase 4; `wrangler.jsonc` D1 `database_id` is a local placeholder until then.
6. Confirm the 100 blank-price rows (mostly floor drainers with two sizes/prices on one page) stay unpublished until prices are entered manually.
7. Schema note for approval: `variants.mrp_paise` is nullable to represent those 100 blank-price rows honestly.
