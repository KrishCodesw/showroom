# Bathware store — PLAN

Status: Phase 1 complete, awaiting approval (foundation, schema, importer, tests, build and live checks done). Next: Phase 2 design system.
Working directory: `D:\Code\scuba`
Sources reviewed: `AGENTS.md`, `PROMPTS.md`, `extract_scuba_all.py`, `scuba_all_products.csv`, `scuba_all_images/`, `SCUBA 2.pdf`.

## 1. What we are building

A mobile-first online store for bathroom and kitchen fittings in India, starting with SCUBA and designed for more brands later. It is a calm, warm showroom: real product photography, plain specific copy, one accent colour, and no invented facts. Customers browse a pre-rendered catalogue, check live price and availability, add to cart, and send a saved order to WhatsApp. There is no online payment, no login and no stock management in this version.

Fixed stack: TypeScript strict, Astro, React islands only for cart, filters, search and admin, Tailwind CSS, Hono on Cloudflare Workers, D1 with Drizzle, R2 for images, Cloudflare Access for `/admin`, pnpm, Vitest, Playwright, GitHub Actions and Wrangler. Ask before adding any dependency.

## 2. Locked decisions

- `STORE_NAME`, `STORE_WHATSAPP` and reply-hours text come from `.env` through one config module. Commit `.env.example`; never commit `.env` or secrets.
- Reply hours display as "As per availability" unless changed in config. Checkout states that the team may contact the customer on that number and that shipping, availability and payment are confirmed on WhatsApp before payment.
- Cloudflare is set up later. Build locally first with Wrangler/Miniflare; Phase 4 staging needs a free Cloudflare account and a `*.workers.dev` URL. A custom domain can wait until the client approves the site.
- Variant grouping: one product per brand + code, with one variant initially. Admin merge/split comes later. This is required because base codes collide across categories and sizes.
- Raw CSV and images live under `data/raw/`. The original root CSV and image zip are preserved under `data/baseline/` for comparing any re-extraction.
- Import all 1,280 rows. Under the improved extraction: 919 publishable and 361 unpublished. Admin fixes unpublished rows later.
- No payment gateway. No stock quantities or stock messages. One `available` on/off switch per variant.
- Blank `selling_price` means sell at MRP and show one price. Never invent a discount.
- Low-res images are shown at or near natural size on a neutral tile. Never upscale them into a hero or fake resolution.
- Product facts not present in the verified data are not invented. Shipping fee, GST rate, return policy, warranty and business details stay config-marked and unstated until confirmed.

## 3. Measured data findings

Baseline CSV (original, kept in `data/baseline/`):

| Item | Baseline | Improved extraction (`data/raw/`) |
|---|---|---|
| Rows / unique codes | 1,280 / 1,280 | 1,280 / 1,280 |
| Source categories | 90 product categories | 90 product categories |
| Images | 1,241 JPEG files, 39 rows without image | 1,268 JPEG files, 12 rows without image |
| Image widths | 51–2,752 px, median 157; 998 under 400, 243 at 400+ | 24–3,168 px, median 157; 1,025 under 400, 243 at 400+ |
| Hero / cutout images | — | 242 hero, 1,026 cutout, 12 missing |
| No flags | 226 | 224 |
| Low-res only | 677 | 695 |
| Publishable under rule | 903 | 919 (+16) |
| Unpublished under rule | 377 | 361 (-16) |
| `low-res photo` flag | 998 | 1,025 |
| `check photo` flag | 20 | 14 |
| `no photo` flag | 39 | 12 |
| Money | 1,180 numeric MRPs; ₹1,250–₹1,20,990; median ₹11,990; all selling_price and stock blank | same |
| Finish | 875 blank `finish`, 234 blank `finish_code`; 106 non-blank codes | same |
| Size | 346 blank; 152 distinct strings | same |

Why the publishable count moved from 903 to 919:
- 18 rows became publishable: recovered hero/cutout photos cleared `no photo`/`check photo` on `SC-1185-BG/BLM/BRG/RG`, `SC-3102-BCP/BG/BLM/BRG/DB/G/RG`, `SC-3360-BG/GM`, `SC-4007-BLM`, `SC-4009-BG`, `SC-4011-CP`, `SC-4012-CP`, `SC-6202-BLM`.
- 2 rows became unpublished: `SC-4012-RG` lost a misassigned hero photo and has no genuine photo; `SC-9715` lost a misassigned shadow image.
- 14 codes that duplicated a product listing across pages now keep the baseline listing when the two listings genuinely conflict (different category/finish/size/price); conflicts are listed in `reports/extraction-report.json` under `duplicate_conflicts`.
- 23 field changes against baseline are listed in `reports/extraction-report.json` under `delta.field_changes` (prices, finish text, category, source page) — each comes from choosing the baseline-matching listing for conflicting duplicates.

Notes:
- 85 blank-price rows are mostly floor drainers with two sizes/prices on one PDF page. They stay unpublished until a human enters the price.
- Re-extraction changed image-related flags and counts; every delta is in `reports/extraction-report.json`.

## 4. Image extraction (completed in Phase 1)

The PDF has two image classes:
- Hero/lifestyle photos: large, roughly 400–3,168 px wide, about one per product page. These are genuinely usable.
- Product cutouts/thumbnails: 24–399 px wide. They are natively low-res in the PDF; no script can restore detail that is not embedded.

What the improved extractor (`scripts/extract_scuba_all.py`) does:
1. Deduplicates repeated text lines and image placements.
2. Uses clip paths (`get_drawings(extended=True)`) and ignores off-page spillover; identifies hero images by visible clip region and embedded pixel size.
3. Matches each hero to the product label inside its visible hero region; falls back to nearest-cutout matching.
4. Groups overlapping cutout pieces (product body + handle/accessory) so a label gets the product body, not a handle.
5. Excludes masked shadows/reflections (mask coverage < 0.03) and tiny slivers.
6. Saves images at native resolution only; never upscales and never uses one finish's hero photo for another finish.
7. Merges repeated codes: same-listing duplicates keep the best image; genuinely conflicting listings keep the baseline-matching row and are reported.
8. Writes `reports/extraction-report.json` with recovered images, changed rows, flags, and duplicate conflicts.

Result: 242 hero + 1,026 cutout = 1,268 photos (was 1,241); 12 missing. 10 heroes were recovered that the baseline had as cutouts; 10 baseline heroes were misassigned and corrected to cutouts.

## 5. D1 schema (Drizzle / SQLite)

All money is integer paise. `effective_price_paise = COALESCE(selling_price_paise, mrp_paise)`.

**brands**
- `id` integer PK, `name` text not null, `slug` text not null unique, `created_at`, `updated_at`.

**categories**
- `id` integer PK, `slug` text not null unique, `name` text not null, `sort_order` integer, `is_active` boolean default true.
- Seed six rows: Basins, Toilets, Faucets, Showers, Kitchen, Drains & Accessories.
- `data/mappings/categories.json` maps each of the 90 source category strings to one of these six slugs.

**products**
- `id` integer PK, `brand_id` FK brands, `category_id` FK categories, `code` text not null, `slug` text not null unique, `title` text not null, `source_category` text not null, `status` text check in (`published`, `unpublished`) default `unpublished`, `review_flags` text, `source_page` integer, `created_at`, `updated_at`.
- Unique (`brand_id`, `code`). Index (`category_id`, `status`), index (`status`).
- `slug` = lowercased `{brand}-{code}` with non-alphanumerics collapsed to `-` (for example `scuba-sc-1004-rg-brg`). It does not change when admin edits price/availability.

**variants**
- `id` integer PK, `product_id` FK products, `finish_label` text, `finish_code` text, `size_label` text, `size_normalized` text, `mrp_paise` integer null, `selling_price_paise` integer null, `available` boolean not null default true, `is_default` boolean not null default true, `created_at`, `updated_at`.
- Check `mrp_paise IS NULL OR mrp_paise > 0`; check `selling_price_paise IS NULL OR selling_price_paise > 0`.
- `mrp_paise` is nullable so the 100 blank-price rows import as unpublished with no invented price; a publishable variant always has a price. Admin can enter a price later.
- Index (`product_id`). Initially exactly one variant per product.

**images**
- `id` integer PK, `product_id` FK products, `variant_id` FK variants null, `r2_key` text not null unique, `width` integer not null, `height` integer not null, `kind` text check in (`hero`, `cutout`, `gallery`), `position` integer default 0, `is_primary` boolean default false, `is_low_res` boolean default false, `alt` text not null, `derivatives` text/JSON, `created_at`.
- Index (`product_id`, `position`). One primary image per product; hero preferred when available, otherwise cutout.

**orders**
- `id` integer PK, `order_number` text not null unique, `token` text not null unique, `idempotency_key` text not null unique, `status` text not null check in (`new`, `contacted`, `availability_confirmed`, `payment_link_sent`, `paid`, `dispatched`, `delivered`, `cancelled`, `refunded`) default `new`.
- `customer_name`, `customer_phone`, `customer_pin` not null; `customer_note`, `customer_gstin` null.
- `subtotal_paise`, `total_paise`, `item_count` integers not null; `created_at`, `updated_at`.
- Index (`status`), index (`created_at`). No payment fields.
- `order_number` format: human-readable, e.g. `ORD-YYMMDD-XXXX` with collision retry. `token` is 32 random bytes, base64url.

**order_items**
- `id` integer PK, `order_id` FK orders on delete cascade, `variant_id` FK variants (restrict/nullable), `product_code` text, `title` text, `finish_label` text, `size_label` text, `unit_price_paise` integer, `quantity` integer check > 0, `line_total_paise` integer, `image_key` text.
- Snapshot fields keep the order page stable if the catalogue changes. `line_total_paise = unit_price_paise * quantity`.

**import_runs**
- `id` integer PK, `source_file` text, `source_hash` text, `started_at`, `finished_at`, `status` text, `total_rows`, `inserted`, `updated`, `published`, `unpublished`, `skipped`, `report_json` text, `error` text.

Migrations live in `migrations/`; Drizzle schema lives in `src/lib/db/schema.ts`.

## 6. Folder structure

```text
scuba/
├─ data/
│  ├─ raw/
│  │  ├─ scuba_all_products.csv        # imported CSV (improved extraction)
│  │  ├─ image_manifest.json           # extractor manifest (widths, kinds, source pages)
│  │  └─ images/                       # 1,268 image files
│  ├─ baseline/                        # original root CSV/zip kept for comparison
│  ├─ source/                          # source PDF (not edited)
│  └─ mappings/
│     ├─ categories.json               # 90 source categories -> 6 target groups
│     └─ finishes.json                 # canonical finish labels/codes/swatches
├─ scripts/
│  ├─ extract_scuba_all.py             # improved extractor
│  └─ import-catalogue.ts              # idempotent importer + validation report
├─ src/
│  ├─ pages/                           # Astro routes
│  ├─ layouts/
│  ├─ components/                      # Astro UI + React islands (cart, filters, search, admin)
│  ├─ styles/                          # tokens.css, global.css
│  ├─ lib/                             # config, db, money, slug, whatsapp, validation, catalogue
│  ├─ worker/                          # Hono app, API routes, Access middleware, rate limit
│  ├─ worker.ts                        # Hono Worker entry: cf(), API routes, Astro pipeline
├─ migrations/                         # D1 SQL migrations
├─ tests/
│  ├─ unit/                            # Vitest: importer, money, slugs, order validation
│  └─ e2e/                             # Playwright: catalogue, cart, checkout, admin
├─ public/                             # self-hosted font, favicon, static fallbacks
├─ .env.example
├─ .gitignore
├─ astro.config.mjs
├─ drizzle.config.ts
├─ package.json
├─ wrangler.jsonc
├─ PROGRESS.md
└─ PLAN.md
```

## 7. URL scheme

| Route | Rendering | Purpose |
|---|---|---|
| `/` | Pre-rendered | Home: warm showroom, categories, selected real products |
| `/c/[category]` | Pre-rendered + islands | Category listing; filters/sort in URL query |
| `/p/[slug]` | Pre-rendered + small live-price script | Product page; finish swatches change photo/price/code/URL |
| `/search` | Pre-rendered shell + island | Search and filters; state in URL |
| `/checkout` | Pre-rendered shell + island | One-screen checkout form |
| `/checkout/confirm/[token]` | Worker-rendered, noindex | Order saved confirmation, Open WhatsApp, Copy message |
| `/o/[token]` | Worker-rendered, noindex | Shareable order page with server-side OG tags; never shows personal data |
| `/admin`, `/admin/products`, `/admin/products/[id]`, `/admin/orders`, `/admin/orders/[id]`, `/admin/import` | Worker-rendered, Access-protected | Admin screens |
| `/api/health` | Worker | Health check |
| `/api/catalogue/availability` | Worker | Live price/availability for variant IDs |
| `/api/orders` | Worker | Validate, price, save order, return order number/token/WhatsApp URL |
| `/api/admin/*` | Worker | Admin mutations, Zod-validated, Access JWT verified |
| `/img/*` | Worker | Serves R2 images with cache headers and absolute public URLs for OG tags |
| `/sitemap.xml`, `/robots.txt` | Worker/static | SEO; sitemap excludes order/admin/noindex routes |
| 404 | Worker/Astro | Real 404 with helpful links |

Examples: `/c/basins`, `/p/scuba-sc-9815-blm`, `/p/scuba-sc-1004-rg-brg`, `/search?q=sc+1102&category=faucets&finish=chrome`, `/o/<32-byte-token>`.

Slug rules:
- Category slugs: `basins`, `toilets`, `faucets`, `showers`, `kitchen`, `drains-accessories`.
- Product slug: `{brand-slug}-{code-slug}`; code is unique per brand, so URLs are stable and clean. Finish variants that share a product later resolve to the canonical product URL or a variant-specific product slug; initially each code is its own product.
- Filters always live in the URL; back/forward restores the same listing state.

## 8. Config and environment

Single `src/lib/config.ts` reads `.env` locally and Worker vars/secrets in Cloudflare. Public values are passed to islands at build time; secrets never reach the browser.

| Key | Public | Purpose |
|---|---|---|
| `STORE_NAME` | yes | Store name in titles, header, WhatsApp copy |
| `STORE_WHATSAPP` | yes | WhatsApp number in E.164 digits (no `+` or spaces) |
| `STORE_REPLY_HOURS` | yes | Default `As per availability` |
| `PUBLIC_SITE_URL` | yes | Canonical/OG absolute base; localhost locally, staging URL when deployed |
| `ENVIRONMENT` | yes | `development`, `staging`, `production` |
| `ACCESS_TEAM_DOMAIN` | server | Cloudflare Access team domain for JWT verification |
| `ACCESS_AUD` | server | Access application audience tag |
| `ORDER_RATE_LIMIT_*` | server | Order-creation rate limit values |

`.env.example` lists every key with placeholders. `.env` is gitignored. `STORE_NAME` and `STORE_WHATSAPP` are needed for real builds; development uses clearly marked placeholders until supplied.

## 9. Architecture and key flows

- **Rendering:** Astro `output: 'server'` is required so the Cloudflare adapter builds the Worker; catalogue pages opt back into static HTML with `export const prerender = true` (checked during Phase 3 with the actual catalogue routes). `wrangler.jsonc` sets `main` to `src/worker.ts`, a Hono app using `cf()` from `@astrojs/cloudflare/hono` (serves static assets, injects the Cloudflare request context) followed by `/api` routes, `notFound()`, `actions()`, `middleware()` and `pages()` (last). Hono handlers receive `env` and `executionCtx` directly. `src/fetch.ts` is not used.
- **Catalogue rendering:** Home, category and product pages are pre-rendered at build time for speed. Product pages reserve exact space for price and Add button; a tiny script fetches live price/availability from `/api/catalogue/availability` and updates only that reserved area. Unavailable variants hide Add and show "Check availability" (WhatsApp).
- **Cart:** React island stores only variant IDs and quantities in `localStorage` (cart survives refresh). Prices shown in the cart are revalidated on checkout; the server never trusts client prices.
- **Checkout:**
  1. Client posts variant IDs, quantities, expected prices and customer fields (name, phone, PIN, optional note/GSTIN) with an idempotency key.
  2. Server validates with Zod, rate-limits, reloads variants from D1, rejects unpublished/unavailable items, and compares current price with expected price.
  3. If a price changed, server returns the new lines and asks the customer to confirm; no order is saved yet.
  4. On confirmation, server recalculates totals from D1, inserts order + items with price snapshots (idempotency key prevents double orders), and returns order number, token, order URL and WhatsApp URL.
  5. Browser keeps the cart until the confirmation page renders. Confirmation page offers "Open WhatsApp" and "Copy message"; WhatsApp opens in the same tab via `https://wa.me/<STORE_WHATSAPP>?text=<encoded>`.
- **WhatsApp message:** order link first, order number, item codes + quantities, total, then "Please confirm availability." Long carts list a few items and "+N more" to keep the URL short.
- **Order page `/o/[token]`:** Worker-rendered so OG title/image work server-side. Shows item photo, code, finish, quantity and price; never name, phone, PIN, address, note or GSTIN. `noindex`. `og:image` is the first item's absolute public image URL; `og:title` is order number + total.
- **Admin security:** every `/admin` and `/api/admin/*` request verifies the Cloudflare Access JWT in the Worker (issuer, audience, expiry, signature via WebCrypto/JWKS). Admin inputs use Zod. No secrets in git.
- **Images:** importer/upload creates WebP derivatives at widths up to the image's natural width (never upscale). R2 keys are content-hashed. Low-res cutouts are served at natural size on a neutral tile.
- **SEO:** unique titles/descriptions from the title rule; canonical tags; Product and BreadcrumbList JSON-LD with only true values; sitemap; robots; descriptive alt text; real 404 and redirects.

## 10. Title rule (approved)

`{brand} {category}[, {finish}][, {size}] — {code}`

Optional parts are omitted when absent. Examples:
- `SCUBA Timeless Aesthetics Basin, Black Matt, 24”x14” — SC-9815-BLM`
- `SCUBA Floor Drainer — SC-1005-CP`
- `SCUBA Ceiling-Mounted Shower (S.S. 304), Rose Gold, 19”x13” — SC-4007-RG`

Finish labels use the canonical finish mapping when available; unknown finish codes stay as raw codes. No invented marketing words.

## 11. Category and finish mappings

- `data/mappings/categories.json`: all 90 source categories mapped to one of the six groups, with `confidence` and `note` fields. Medium-confidence cases flagged for review: Pull-Out Faucet, Jet Spray, Wall-Mounted Movable Sink Cock, Pull-Out Mixer With ARO Connection, Two Function Bathroom Diverter Concept, Bathtub Standing Faucet with Telephone Shower, Drinking Water ARO Tap, Hand Dryer, Bath Chair, Table Mounted Swan Neck, WUDU Basin, Digital Faucet with Kitchen Sink (S.S 304).
- `data/mappings/finishes.json`: canonical finish labels, codes and swatch tokens. Compound/unknown codes remain raw and use a neutral swatch; no colour is guessed.
- Both files are brought for review before Phase 1 import is considered final.

## 12. Phases and acceptance checks

**Phase 1 — Foundation and import**
- Init git repo, Astro + Tailwind + Cloudflare adapter + Hono Worker + Drizzle + D1 migrations; configure local D1/R2; add `.env.example`.
- Raw files in `data/raw/`; baseline preserved in `data/baseline/`.
- Draft mappings; improved extractor run; validation report; import all rows.
- Tests: duplicate codes update (never duplicate), blank price unpublished, any non-low-res flag unpublished, low-res-only with price published, blank selling price = MRP one price, running importer twice is idempotent, stock ignored.
- Verify report counts and explain deltas from baseline. Typecheck, lint, tests, build pass; stop for approval.

**Phase 2 — Design system**
- Tokens (warm off-white ground, near-black ink, deep brass accent), one self-hosted variable font, at most five text sizes, spacing scale, radius rule, button style, tabular prices.
- Components: buttons, quantity stepper, finish swatches, product card, bottom sheet, all states (loading, empty, error, unavailable, offline, order-save-failed, WhatsApp-not-opened).
- `/styleguide` using real imported products, including long names, low-res images and unavailable items.
- Playwright screenshots at 360, 768, 1280; self-critique against section 5; fix; stop for approval.

**Phase 3 — Catalogue**
- Home, category, product, search, filters; URL state; back-button scroll/filter restore; finish swatches change photo/price/code/URL instantly.
- Meet responsive/accessibility rules at 360, 390, 768, 1280, 1920 and phone landscape.
- Measure LCP < 2.0 s, INP < 200 ms, CLS < 0.05 on throttled mid-range mobile; catalogue JS < 80 KB gzipped; report real numbers. Stop for approval.

**Phase 4 — Cart and WhatsApp checkout**
- Cart bottom sheet on phones / side drawer on desktop; sticky bottom cart bar that does not cover content.
- Checkout form, order saving, idempotency, price-change confirmation, unavailable-item rejection, confirmation page, order page, WhatsApp handoff, OG preview.
- Playwright tests: successful order, double tap, changed price, item made unavailable while in cart, save failure, long cart, order page leaks no personal data.
- Requires Cloudflare account + `STORE_WHATSAPP` for a staging URL; test handoff/link preview on real Android and iPhone. Stop for approval.

**Phase 5 — Admin**
- Protected product editing, bulk upload with preview, image upload, publish/unpublish, orders and statuses, mapping management.
- Access JWT verification tested for every admin route. Stop for approval.

**Phase 6 — Launch readiness**
- SEO, analytics, error logging, Lighthouse check in CI, D1/R2 backups, staging deploy.
- Audit every AGENTS.md item with pass/fail and evidence. Stop for approval.

## 13. Open questions / confirmations

1. Confirm the exact spelling of `STORE_NAME`: "Bath Sudio" (as written) or "Bath Studio"? Development currently uses "Bath Sudio".
2. What is the real `STORE_WHATSAPP` number? Development uses placeholder `910000000000`; Phase 4 needs the real number.
3. Review the drafted `data/mappings/categories.json` (especially the 12 medium-confidence entries) and `data/mappings/finishes.json`.
4. Cloudflare account and `*.workers.dev` staging URL are needed before Phase 4.
5. Confirmed: reply-hours text "As per availability", checkout wording, title rule, and leaving missing business facts unstated/config-marked until supplied.
6. Confirmed: improved extractor replaces the baseline CSV/images for import; baseline is preserved in `data/baseline/`.
