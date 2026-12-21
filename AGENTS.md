# AGENTS.md: Bathware online store

Read this fully before any work. It overrides your defaults. Store name is not decided: use `STORE_NAME` from one config file.

## 1. What we are building
An online store in India for bathroom and kitchen fittings. First brand: SCUBA (about 1,280 catalogue entries). More brands will follow, so nothing may be SCUBA-specific outside the importer.
Project budget is Rs 5 lakh. It must look and feel like a premium, deliberately designed store.
Customers are mostly on phones: homeowners renovating, plus contractors and designers. Items cost about Rs 500 to Rs 1,00,000. They compare finishes and sizes before buying.
Reference for range: https://bathkart.in (do better; copy no text, images or layout).

## 2. Stack (fixed; ask before adding any dependency)
TypeScript strict. Astro, with React islands only for cart, filters, search and admin. Tailwind CSS. Hono on Cloudflare Workers. Cloudflare D1 with Drizzle. R2 for images. Cloudflare Access for /admin. pnpm. Vitest and Playwright. GitHub Actions and Wrangler. No Shopify, no Next.js, no separate server.
Check current official docs for Astro, Wrangler and D1. Do not write them from memory.

## 3. Data
Inputs: `data/raw/scuba_all_products.csv`, `data/raw/images/`.
Columns: brand, category, code, finish, finish_code, size, mrp, selling_price, stock, image_file, image_width_px, source_page, review_flags.
The data was auto-extracted and is NOT verified.
- Money is stored as integer paise.
- Code is unique per brand. Keep our own internal IDs. Re-import updates, never duplicates.
- Schema: brands, categories, products, variants (finish, size, price, available), images, orders, order_items, import_runs.
- Map about 94 source categories into: Basins, Toilets, Faucets, Showers, Kitchen, Drains & Accessories. Keep the mapping in an editable file.
- Group finish variants into one product only when the importer can show why; an admin can split or merge.
- Rows with a blank price or any price/photo flag other than "low-res photo" import as unpublished.
- Blank selling_price means sell at mrp and show one price. Never invent a discount.
- NO stock management in this version. Ignore the `stock` column; no quantities held or stock messages. Every published variant with a price can be added to the cart. Admin has one "available" on/off switch; when off, hide Add and show "Check availability" (WhatsApp).
- Low-res images: show at or near natural size on a neutral tile. Never upscale into a hero.
- Never invent specs, warranty, reviews, ratings, delivery dates, stock counts or testimonials.

## 4. Customer experience
Borrow Blinkit's lack of friction, not its grocery density or urgency. This is a considered purchase.
- Add from a card or product page in one tap; the button becomes a quantity stepper.
- Sticky bottom cart bar on phones (count, total, View cart). It must not cover content.
- Cart is a bottom sheet on phones, side drawer on desktop.
- Category navigation reachable with a thumb. Search always one tap away, tolerant of codes like "sc 1102" and "SC-1102".
- Filters (category, brand, finish, price, size) in a bottom sheet with live result count; state lives in the URL.
- Back button returns to the same scroll position and filters.
- Finish swatches change photo, price, code and URL instantly.
- Checkout is one short screen: name, phone, PIN code, optional note and GSTIN, then "Send order on WhatsApp". No login, no payment on the site. Cart and form survive refresh. Flow in section 8.
- WhatsApp enquiry on every product with code and link prefilled.
- Design every state: loading, empty, error, unavailable, offline, order save failed, WhatsApp did not open.
- No login wall, pop-ups on entry, fake scarcity or countdown timers.

## 5. Design
Direction: a calm, warm showroom. Products and photography carry the page.
- One warm off-white ground, one near-black ink, one accent (deep brass), used for actions. Define tokens once. Meet WCAG AA.
- One self-hosted variable font, at most five text sizes. Prices use tabular figures.
- One spacing scale, one radius rule, one button style.
- Left-aligned, generous space, large real images, plain specific copy.
BANNED: purple/blue gradients, glassmorphism, glowing blobs, emoji as icons, rows of three icon cards, pill badges above headings, centred hero with two buttons, fake stats, lorem ipsum, stock phrases ("Elevate your bathroom", "Discover luxury"), card shadows everywhere, scroll hijacking, intro loaders, autoplay carousels.

## 6. Responsive and accessibility
Design at 360px first. Verify 360, 390, 768, 1280, 1920 and phone landscape.
No horizontal page scroll. Touch targets 44px or more. Inputs 16px or more (avoids iOS zoom). Use dvh and safe-area insets. Correct keyboard types and autocomplete. Works by keyboard, visible focus, focus trapped in sheets, reduced motion respected. Never block pinch zoom. Hover is never the only way to do something.

## 7. Speed budget (failing it fails the task)
On a throttled mid-range mobile: LCP < 2.0s, INP < 200ms, CLS < 0.05.
Initial JS on catalogue pages < 80KB gzipped. Pre-render catalogue pages; fetch price and availability live into reserved space. Responsive WebP with width and height, lazy below the fold. Animate only transform and opacity, 150-250ms. Prefetch on intent.

## 8. Checkout and security (non-negotiable)
There is NO online payment in this version. Do not add a payment gateway.
1. The browser sends variant IDs, quantities and customer details. Reject unpublished or unavailable items. If a price changed, show it and ask to confirm.
2. The server calculates the total from D1 (never trust client prices), saves the order with price snapshots, then returns the order number and link. Use an idempotency key so a double tap makes one order.
3. Navigate in the same tab to `https://wa.me/<STORE_WHATSAPP>?text=<URL-encoded>` (a popup after a network call gets blocked). Also show a confirmation page with an "Open WhatsApp" button and "Copy message". Keep the cart until that page is shown.
4. Message: order link first, then order number, items with code and quantity, total, "Please confirm availability." For long carts, list a few items and "+N more" so the link stays short.
- Order page `/o/<token>`: long random token, noindex, shows each item's photo, code, finish, quantity and price. NEVER shows name, phone, address, note or GSTIN. Set og:image to the first item's photo (absolute URL, publicly readable) and og:title to order number and total, rendered server-side so WhatsApp can preview it.
- A saved order does not mean the message was sent. Statuses: new, contacted, availability confirmed, payment link sent, paid, dispatched, delivered, cancelled, refunded. The team sends a Razorpay payment link by hand and updates status in admin.
- Tell the customer on checkout that the team may contact them on this number, and that shipping and availability are confirmed before payment. Reply hours and the WhatsApp number come from config.
- Verify the Access JWT in the Worker for every admin route. Validate input with Zod. Rate-limit order creation. Collect only the fields listed. No secrets in git.

## 9. SEO
Clean stable URLs, unique titles and descriptions, Product and BreadcrumbList JSON-LD (only true values), canonical tags, sitemap, robots, alt text, real 404 and redirects.

## 10. How you work
- One phase at a time. Plan in under 15 lines, then build. Stop at the end for approval.
- Small changes and commits. Read a file before editing it.
- A task is done only when typecheck, lint, tests and build pass and you have run it. Paste the real output.
- For UI, take Playwright screenshots at 360, 768 and 1280, look at them, fix problems. If you cannot view images, say so and give me the screenshot paths.
- Never fake success: no mocked API presented as working, no skipped or weakened tests, no silent TODOs.
- If a fact is missing (shipping fee, GST rate, return policy, warranty, business details), put it in config, mark it, and ask. Do not guess.
- Keep `PROGRESS.md`: done, next, open questions.
