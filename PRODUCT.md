# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Homeowners renovating bathrooms and kitchens, plus contractors and designers in India. Primary job: compare finishes and sizes before buying fittings priced from Rs 500 to Rs 1,00,000, then place an order via WhatsApp.

## Product Purpose

A calm, warm online showroom for bathroom and kitchen fittings (first brand: SCUBA, about 1,280 catalogue entries). Real product photography carries the page; plain specific copy; no invented prices, stock, warranty, reviews, or testimonials. Customers browse a pre-rendered catalogue, check live price and availability, add to cart, and send a saved order to WhatsApp. No login, no online payment.

## Positioning

Do better than bathkart.in: calmer, deliberately designed, mobile-first, no copied text/images/layout, no fake scarcity or countdown timers. Warm off-white ground, near-black ink, deep brass accent; one self-hosted variable font; five text sizes.

## Operating Context

Mobile-first (360px up), Indian market, considered purchase not urgent grocery. Customers compare finishes and sizes. Checkout is one short screen: name, phone, PIN code, optional note and GSTIN, then Send order on WhatsApp. Cart and form survive refresh.

## Capabilities and Constraints

- STORE_NAME = "Bath Studio"; STORE_WHATSAPP placeholder until real E.164 number supplied
- WhatsApp checkout only; no payment gateway, no login wall
- No stock management; one `available` on/off switch per variant; when off, hide Add and show Check availability (WhatsApp)
- Blank selling price = MRP; show one price, never invent a discount
- `variants.mrp_paise` nullable; blank-price rows import unpublished
- Low-res images shown at natural size on neutral tile; never upscaled into hero
- Money stored as integer paise
- One product per brand + code; one variant initially; admin merge/split later
- About 94 source categories mapped to six groups: Basins, Toilets, Faucets, Showers, Kitchen, Drains & Accessories
- Pre-rendered catalogue pages; live price/availability fetched into reserved space
- Stack: Astro, React islands (cart, filters, search, admin), Tailwind CSS, Hono on Cloudflare Workers, D1 with Drizzle, R2 for images, Cloudflare Access for /admin, pnpm, Vitest, Playwright

## Brand Commitments

Name: Bath Studio. Palette: warm off-white (#faf8f5), near-black ink (#18181b), deep brass accent (#b8860b). Font: Instrument Sans (self-hosted variable).

## Evidence on Hand

AGENTS.md (product brief), PROGRESS.md (phase status), PLAN.md (phases and decisions), data/raw/scuba_all_products.csv (1,280 imported rows), data/mappings/ (editable category and finish mappings), reports/import-report.json (import validation).

## Product Principles

- Products and photography carry the page; surfaces stay quiet
- Every state designed: loading, empty, error, unavailable, offline, order save failed, WhatsApp did not open
- No login wall, pop-ups on entry, fake scarcity, countdown timers, or stock phrases
- Touch targets 44px+, inputs 16px+, works by keyboard with visible focus
- LCP under 2.0s, INP under 200ms, CLS under 0.05 on throttled mid-range mobile

## Accessibility & Inclusion

WCAG AA color contrast; correct keyboard types and autocomplete; never block pinch zoom; hover never the only way to do something.
