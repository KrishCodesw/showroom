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

## Phase 4 — Cart and WhatsApp checkout (done, awaiting approval)

### Done
- Cart: vanilla TS modules in `src/lib/cart/` (`store.ts`, `client.ts`), `localStorage` key `bath-studio.cart.v1`; server-rendered slot markup (Add / Check availability / quantity stepper) on product cards and product pages; Add from card or product page switches to a stepper in one tap; quantity controls inside the cart update card steppers and badge.
- Cart layer: mobile sticky bar (`#cart-bar`, count, total, View cart) below 48rem with body bottom padding so content is never covered; bottom sheet below 64rem; right-hand drawer at 64rem+; focus trap, scroll lock, Escape/backdrop close, focus restore. Checkout/confirmed/order/admin pages hide the bar.
- Live revalidation: `/api/catalogue/availability` reads D1 and returns published/available/effective price; visible cards, product slots, cart and checkout lines revalidate; unavailable items hide Add and show Check availability (WhatsApp with code and link). Admin availability off makes variants unorderable server-side.
- Checkout `/checkout` (noindex, pre-rendered): summary + form (name, mobile, PIN code, optional note, optional GSTIN), inline validation, draft in `sessionStorage`, cart and draft survive reload, idempotency key in `sessionStorage` kept until `/checkout/confirmed` is shown. Client sends only variant IDs, quantities, `expectedPricePaise` and customer fields.
- Orders API `POST /api/orders`: requires `Idempotency-Key` (8–100 chars); replays an existing saved order before rate limiting; else fixed-window per-IP rate limit (`ORDER_RATE_LIMIT_MAX` / `_WINDOW_SECONDS`, returns 429 + `Retry-After`); Zod validation; D1 resolves prices/totals and snapshots each line; blank selling price uses MRP; unpublished/unavailable/unpriced/unknown variants return 409 `items_unavailable`; changed prices return 409 `price_changed` with old and current prices and save nothing; confirmation resubmit updates cart price snapshots and saves once.
- Order numbers `BS-<yymmdd>-<4 base32>` with collision retry; 32-byte base64url token; `image_key` snapshot; D1 batch insert orders + order_items.
- WhatsApp: `https://wa.me/<digits>?text=<encoded>`; message is order link first, order number, up to five item lines (`code xqty`) then `+N more`, total, `Please confirm availability.` Checkout saves the order, stores the result plus one-time `autoOpen` / `pendingClear` flags, navigates in the same tab to `/checkout/confirmed`, which auto-opens WhatsApp after 450ms and clears cart, draft and key only once that page is shown. Confirmation page offers Open WhatsApp and Copy message (clipboard + textarea/selection fallback) and a "WhatsApp did not open" fallback after 2.6s.
- `/o/<token>` (noindex, no-store, dynamic): shows item photos, code, title, finish, quantity, unit/line prices, total and public status; never renders customer name, phone, PIN, note or GSTIN; server-rendered absolute `og:image` (first item photo) and `og:title` (order number and total); unknown/invalid tokens return a real 404.
- Admin: `/admin` (noindex, no-store, dynamic) lists orders with contact details for the team, per-order status select (`new, contacted, availability_confirmed, payment_link_sent, paid, dispatched, delivered, cancelled, refunded`), variant search, and availability switch per variant. `/api/admin/*` JSON routes. Cloudflare Access RS256 JWT verification remains supported when `ACCESS_TEAM_DOMAIN`/`ACCESS_AUD` are set; otherwise the Worker-managed password login in Phase 4.1 protects admin. Worker gate covers `/admin` and `/admin/*`, Hono middleware covers `/api/admin/*`; state-changing admin requests require same-origin. Unconfigured admin fails closed with 503.
- Config: `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` (optional), `ORDER_RATE_LIMIT_MAX`, `ORDER_RATE_LIMIT_WINDOW_SECONDS` in `.env`/`.env.example`/`wrangler.jsonc`; `ADMIN_PASSWORD` (16+ chars) is server-only (local `.env`, production Worker secret); `.env` is git-ignored.
- Deployment (Cloudflare staging): D1 `bathware-store-db` (`b390e73f-5cf4-4584-9f15-7fa1ed165251`, APAC) created and migration `0000_reflective_morgan_stark.sql` applied remotely; full catalogue imported into remote D1 — 1 brand, 6 categories, 1,280 products (919 published), 1,280 variants, 1,268 images, 1 import run. R2 bucket `bathware-store-images` created (binding exists, unused by code). Worker `bathware-store` deployed to `https://bathware-store.krishjain-w.workers.dev`; `wrangler.jsonc` and staging build use that URL (canonical, OG, WhatsApp order links) and `STORE_WHATSAPP=918976040283`. Local `.env` keeps `http://localhost:4321`/development for dev and Playwright (staging build was produced from staging `.env` values; restore local after build). Remote smoke checks: `/api/health` 200 DB ok; order creation 201 with correct total/WhatsApp URL; idempotent replay 200 same order; price mismatch 409 `price_changed`; `/o/<token>` 200 with `no-store`, `noindex, nofollow`, correct OG title/image and no customer PII; unknown token 404; `/admin` 503 until Access is configured; test orders deleted from remote (orders/order_items back to 0).
- Screenshots: `reports/screenshots/phase4-*.png` for cart bar/sheet at 360, cart at 768, drawer at 1280, checkout at 360/768/1280, price change, unavailable, confirmed, order page at 360/1280, admin login at 360/1280 and error state, signed-in admin at 360/768/1280. Reviewed at 360/768/1280; fixed dynamic checkout/admin markup styles that had been missed by Astro scoped CSS, and fixed the price-change row layout.

### Checks (run on final tree)
- `pnpm typecheck` — passed.
- `pnpm lint` — passed.
- `pnpm check` — 67 files, 0 errors, 0 warnings, 0 hints.
- `pnpm test` — 6 files, 70 tests passed (new `orders.test.ts`, `access.test.ts`, `orders-db.test.ts` incl. real local D1 via `getPlatformProxy`, route auth with stubbed JWKS, rate limiter, public order PII checks).
- `pnpm build` — passed (catalogue pre-rendered; client catalogue JS remains below 80KB gzip: cart chunk ~3.8KB, product page script ~1.4KB, checkout ~3.8KB, confirmed ~1.2KB; React island only loaded on filter pages as before).
- `npx playwright test` — 68 passed (new `cart.test.ts` 6 tests + `checkout.test.ts` 8 tests; existing 54 regression tests pass). Flows covered: card add→stepper persistence, bottom sheet focus trap/Escape/backdrop, drawer, product qty/finish switch, live card revalidation, sticky bar not covering footer, validation, draft reload, real order creation, same-tab WhatsApp handoff, confirmation copy/clear, public order page OG/noindex/no PII/404, price-change confirm, unavailable/429/500/network/400 states, empty states, no horizontal overflow, admin denied/API fail closed.

### Known limitations / notes
- Rate limiting is an in-memory fixed-window bucket per Worker isolate; it stops accidental double taps and casual abuse in one isolate but is not a global edge guarantee. Add Cloudflare edge rate limiting (or a D1-backed bucket) before high-traffic launch.
- Password admin login replaces the need for Cloudflare Access: `/admin/login` + 24-hour signed session cookie + `/admin/logout`, with login rate limiting per IP, same-origin protection and missing-secret fail-closed behavior. The authenticated admin UI is now covered end-to-end locally in Playwright (login, wrong password, cookies, orders, status, search, availability, sign out). Cloudflare Access JWT mode remains as an optional path and is unit-tested with a locally generated RS256 key and stubbed JWKS fetch; the live Access flow is not exercised because Access is not configured.
- Local development uses `PUBLIC_SITE_URL=http://localhost:4321`; deployed staging uses `https://bathware-store.krishjain-w.workers.dev`. Build-time config (`publicConfig`) is inlined from `.env`, so a staging build needs the staging URL in `.env` at build time; build-time `.env` values were swapped for staging and restored to local after deploy.
- `robots.txt` is currently Cloudflare's default (no project file) and `sitemap.xml`/`sitemap-index.xml` return 404 — SEO files were not implemented in earlier phases. Flagged for a follow-up if in scope.
- `GET /api/catalogue/availability` accepts up to 100 IDs per request; no stock counts exist anywhere.

### Open questions / confirmations needed (Phase 4)
1. Confirm `STORE_WHATSAPP=918976040283` (found in `.env`, now also in staging build/Worker vars) is the live business WhatsApp number.
2. Production domain: currently deployed at `https://bathware-store.krishjain-w.workers.dev`. If a custom domain is wanted, attach it in Cloudflare and give me the URL so `PUBLIC_SITE_URL`, `wrangler.jsonc` and the build can be updated.
3. Admin password secret: set `ADMIN_PASSWORD` (16+ characters) with `npx wrangler secret put ADMIN_PASSWORD`. Until it is set, `/admin`, `/admin/login` and `/api/admin/*` fail closed with 503 (the deployed staging Worker is in this safe state). Cloudflare Access is optional now; no Zero Trust or card is needed.
4. R2 bucket `bathware-store-images` was created to keep the binding; code serves images as static assets. Confirm whether to keep it or remove the binding.
5. `STORE_REPLY_HOURS` is still the placeholder "As per availability".
6. Unconfirmed policies/facts to supply before showing them: shipping fee, GST rate, return policy, warranty, business name/address/contact details. Checkout copy currently only says shipping and taxes are not added on the site and are confirmed on WhatsApp before payment.
7. Confirm edge rate limiting approach for production (Cloudflare rate limiting rule recommended; staging `wrangler.jsonc` uses 10 orders/10 min per isolate) and whether preview URLs should be disabled.

## Phase 4.1 — Worker-managed admin password login (deployed, live secret pending)

### Done
- Password mode: `src/lib/auth/admin-session.ts` creates a stateless HMAC-SHA256 session token (`v1.<payload>.<signature>`, 24-hour expiry) whose signing key is derived from `ADMIN_PASSWORD`, so changing the password revokes every session. The cookie is `bath_admin_session` with `Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=86400`.
- Login/logout routes: `GET /admin/login` renders a sharp, paper/ink login page (Instrument Sans, 16px input, 44px targets, noindex/no-store); `POST /admin/login` verifies the password in constant time, rate-limits attempts per IP (10 per 10 minutes) and resets the bucket on success; `POST /admin/logout` clears the cookie; `GET /admin/logout` is a harmless redirect. All POSTs require same-origin. Access mode (`ACCESS_TEAM_DOMAIN`/`ACCESS_AUD` set) still takes precedence and redirects `/admin/login` to `/admin`; partial Access config fails closed rather than falling back to password mode.
- Gate behavior: signed-out `/admin` and `/admin/*` redirect (302) to `/admin/login` in password mode; `/api/admin/*` returns 401 JSON (`missing_session` / `invalid_session` / `session_expired`); missing or short `ADMIN_PASSWORD` (under 16 chars) with no Access returns 503 `not_configured`. `admin.astro` shows the mode-aware denied copy and a "Sign out" button in password mode; admin client error copy no longer mentions Cloudflare Access.
- Config: `ADMIN_PASSWORD` added to `.env.example` (blank), local git-ignored `.env` (dev password), `AppBindings`; `wrangler.jsonc` documents the secret command. No dependency added.
- Tests: new `tests/unit/admin-session.test.ts` (session signing/expiry/tamper/wrong password, cookie attrs, login/logout routes, origin checks, per-IP rate limit and reset, Access precedence/partial-config failure, unconfigured 503s, HTML escaping, header checks); `orders-db.test.ts` adds password-session admin API flow (login→cookie→list/search/status/availability, cross-origin rejection, logout); new `tests/e2e/admin.test.ts` covers wrong password → sign in → order/status/search/availability toggle+restore → responsive screenshots → sign out; updated checkout e2e signed-out gate test. Existing importer-db full-catalogue test timeout raised to 180s (suite grew to 7 parallel files and it timed out once at 60s; no assertion weakened).
- Deployed to staging: Worker version `68d49925-575e-478e-9000-7228af618294`. Live smoke: `/api/health` 200 staging DB ok; home 200 with staging canonical/WhatsApp; `/admin` (and `/admin/login`) return the fail-closed 503 denied page (`not_configured`); `/api/admin/orders` returns 503 `admin_not_configured`. This is expected until the secret is set.

### Checks (run on final tree)
- `pnpm typecheck` — passed.
- `pnpm lint` — passed.
- `pnpm check` — 72 files, 0 errors, 0 warnings, 0 hints.
- `pnpm test` — 7 files, 86 tests passed.
- `pnpm build` — passed (staging build used for deploy; local `.env` restored after).
- `npx playwright test` — 69 passed (1.3m). Screenshots reviewed: `phase4-admin-login-360.png`, `phase4-admin-login-1280.png`, `phase4-admin-login-error-360.png`, `phase4-admin-360.png`, `phase4-admin-768.png`, `phase4-admin-1280.png`.

### Next
- User runs `npx wrangler secret put ADMIN_PASSWORD` (16+ characters, never shared in chat) to set the production staging secret, then live login/order/status/search/availability/sign-out is verified against `https://bathware-store.krishjain-w.workers.dev`.

## Phase 5 — Hero refresh, shared footer and content pages (done, awaiting approval)

### Done
- Home hero only: new full-bleed right product image (`/images/products/sc-9822-blm.jpg`, SCUBA SC-9822 in black) blended into the warm ground with a left-to-right CSS mask; headline replaced with the approved two-line line "Designed to be seen. Specified to fit." The old subhead was removed and nothing was added in its place; no eyebrow, buttons added, fake claims, partner marks or social links. Headline size is capped so it stays two lines at 360, 390, 768, 1280 and 1920; the rest of the home page is unchanged.
- Shared footer (`Base.astro`): five columns at desktop / two at tablet / stacked at phone — brand note, Shop categories, Company (Home, About Us, FAQs, Contact Us, Search by product code), Policies (Policies hub, Privacy Policy, Terms & Conditions, Shipping Policy, Refund & Returns Policy) and Contact (WhatsApp us, email `mailto:`, phone `tel:`, hours, address). No Blog link and no newsletter signup. Touch targets are at least 44px on coarse pointers; links wrap safely without horizontal overflow.
- Contact config: `STORE_EMAIL=contact@bathkart.in`, `STORE_PHONE=+91 7700998513`, `STORE_ADDRESS=3rd floor, 1266, Road No.3, Motial Nagar No.1 Goregaon (w), Mumbai-400062`; `STORE_REPLY_HOURS` changed from the placeholder to `Mon-Fri, 11:00 am - 5:00 pm`. Added to `StoreConfig`, defaults, `publicConfig`/vite keys, `telHref()`, `.env.example`, local `.env`, `wrangler.jsonc` vars and updated `tests/unit/config.test.ts`.
- New pre-rendered pages (`export const prerender = true`, shared `ContentPage.astro` shell with breadcrumb, title, lede, canonical and meta):
  - `/about` — what the store lists (919 published products across 6 categories, with live category links/counts), photography notes, how ordering works.
  - `/faqs` — native `<details>/<summary>` questions on ordering, payment, price changes, code search, finishes, availability, order page privacy and stored details.
  - `/contact` — WhatsApp, phone, email, hours and address from config, plus links to code search and FAQs.
  - `/policies` — hub linking to the four policy pages.
  - `/privacy-policy`, `/terms`, `/shipping-policy`, `/refund-policy` — drafted from current site behaviour only; unknowns marked with a visible `Draft policy` note and `TO CONFIRM` markers.
- Policy facts intentionally pending in `src/lib/policy-config.ts` (`null` → `PendingFact.astro` renders "To confirm"): effective date, shipping charges, coverage, delivery time and tracking; damage claim window; return window and conditions; refund timeline and method; jurisdiction; order-data retention period. No fees, windows or legal terms invented.
- Original copy throughout; no Bathkart marketing copy, invented specs, warranty, delivery dates or testimonials.
- Tests: new `tests/e2e/content-pages.test.ts` (14 behaviour/accessibility assertions + 24 screenshots at 360/768/1280) covering footer links and details, navigation from footer, contact methods, FAQ expand, policies hub, inline link spacing, status 200, titles, canonical URLs, draft markers and no horizontal overflow on every new page.
- Screenshots: `reports/screenshots/phase5-{about,faqs,contact,policies,privacy-policy,terms,shipping-policy,refund-policy}-{360,768,1280}.png`; refreshed `reports/screenshots/r2-home-*.png` includes the new footer. Reviewed sampled screenshots at all three widths; layout, spacing and footer wrap are clean.

### Checks (run on final tree)
- `pnpm typecheck` — passed.
- `pnpm lint` — passed.
- `pnpm test` — 7 files, 86 tests passed (config tests updated for new contact fields and `telHref`).
- `pnpm check` — 0 errors, 0 warnings, 0 hints.
- `pnpm build` — passed; all eight new pages pre-rendered under `dist/client/`.
- `npx playwright test` — 107 passed (including 38 new content-page tests; admin and catalogue suites pass with the local dev password set to 16+ chars). All new pages and footer checked at 360/768/1280 with zero horizontal overflow.

### Open questions / confirmations needed (Phase 5)
1. Policy facts still marked `TO CONFIRM` in `src/lib/policy-config.ts`: effective date; shipping charges, delivery coverage, delivery time and tracking; damage claim window; return window and conditions; refund timeline and method; governing law/jurisdiction; order-data retention. Fill each `null` with settled wording (or confirm drafting) before treating the policies as final. Local contact details are shown as supplied; the policy drafts are not legal advice.
2. Confirm the contact details now shown site-wide are the correct ones for this store: `contact@bathkart.in`, `+91 7700998513`, `Mon-Fri, 11:00 am - 5:00 pm`, `3rd floor, 1266, Road No.3, Motial Nagar No.1 Goregaon (w), Mumbai-400062`.
3. Blog and newsletter signup are deliberately omitted for now; tell me when to add them (and for newsletters, what consent/retention rules apply).
4. The staging Worker was not redeployed in this phase; `wrangler.jsonc` carries the new contact vars but the live staging site will keep old reply hours/footer until the next deploy.
