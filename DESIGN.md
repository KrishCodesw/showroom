# Design system

Bath Studio's storefront direction: a calm, warm showroom. Products and photography carry the page; the interface stays quiet, left-aligned and sharply rectangular. Tokens live in `src/styles/tokens.css` and are shown live at `/styleguide`.

## Colour

Defined once in `src/styles/tokens.css`. Ink does the work of actions; deep pine is the only accent and is reserved for selection and focus marks. Brass was removed.

| Token | Value | Use |
| --- | --- | --- |
| `--color-ground` | `#f6f4ef` | Page background |
| `--color-surface` | `#ffffff` | Cards, inputs, sheets |
| `--color-subtle` | `#efece4` | Image frames, quiet panels |
| `--color-ink` | `#171614` | Text, primary actions, focus borders |
| `--color-muted` | `#6a665e` | Secondary copy |
| `--color-faint` | `#918b80` | Meta labels and counts (not body copy) |
| `--color-line` | `#e2ddd3` | Hairline borders |
| `--color-line-strong` | `#c8c1b4` | Hover borders, swatch outlines |
| `--color-accent` | `#1f3d35` | Selection and focus marks only |
| `--color-accent-hover` | `#16302a` | Accent hover |
| `--color-accent-soft` | `#e7ede9` | Tinted panels |
| `--color-success` | `#1f3d35` | Confirmation |
| `--color-danger` | `#8f3327` | Errors |

Finish swatches use the 17 colours in `data/mappings/finishes.json` (copied to `src/data/catalogue/finishes.json`); unknown finishes use the neutral swatch and the label "Other / not specified".

## Type

One self-hosted variable font: Instrument Sans. Five sizes, no more.

| Token | Size | Use |
| --- | --- | --- |
| `--text-xs` | `0.75rem` | Meta, captions, swatch labels |
| `--text-sm` | `0.875rem` | Card titles, links, controls |
| `--text-md` | `1rem` | Body, prices, inputs |
| `--text-lg` | `clamp(1.375rem, 1.15rem + 0.8vw, 1.875rem)` | Page and section headings |
| `--text-xl` | `clamp(2.5rem, 1.6rem + 4.2vw, 4.5rem)` | Hero headline and 404 only |

Headings use tight tracking (`-0.03em` to `-0.04em`). Prices use `.price` with tabular figures.

## Geometry and spacing

- **Radius:** zero everywhere. No rounded corners on buttons, cards, inputs, sheets or swatches.
- **Container:** `.shell` with `--shell-max: 78rem` (1248px) and `--shell-pad`: `1.25rem` → `2rem` at 48rem → `2.5rem` at 74rem. Every page section uses it; nothing sits flush to the viewport edge.
- **Spacing scale:** `--space-1` to `--space-24` (0.25rem steps to 6rem). Sections use `--space-10` to `--space-16`.
- **Borders:** hairlines (`1px solid var(--color-line)`) do the separating. No shadows, gradients, glass or glow.

## Layout by screen size

| Width | Navigation | Product grid | Category filters |
| --- | --- | --- | --- |
| 360–479px | Brand + search + Menu panel | 1 column | Bottom sheet (`max-height: 88dvh`) |
| 480–767px | Same | 2 columns | Bottom sheet |
| 768–1023px | Same | 3 columns | Bottom sheet |
| 1024–1183px | Desktop category nav | 3 columns | Sidebar (`15rem`) + 3 columns |
| 1184px+ | Desktop category nav | 4 columns | Sidebar (`15rem`) + 4 columns |

The shell caps content at 1248px on 1920px screens. Section headings pair a left title with a right-aligned text link. Cards share a fixed `4:3` media frame so rows align; cut-out images are capped at their natural pixel width (`--img-max`) and never upscaled, hero photos fill the frame with `object-fit: cover`.

## Components

- **Buttons:** `.button` (ink fill, surface text) and `.button--quiet` (surface fill, ink hairline). Square corners, minimum height `2.75rem` (44px), transitions limited to `background-color` and `border-color` over 150ms. No hover-only affordances.
- **Product card** (`ProductCard.astro`): whole media/body region is one link to `/p/<slug>`; footer holds price and Add (or Check). Title comes from `displayName()`, which strips the trailing code, finish and size duplicates from the imported title.
- **Finish swatches** (`FinishSwatches.astro`): square chips in a grid, each shows label and swatch colour; selecting one updates image, price, code, finish/size details, WhatsApp link, URL (`replaceState`) and availability without a page load.
- **Filters** (`c/[category].astro`): finish radios carry swatch colours; counts are finish families (one card per family). Price and size match across the family. State lives in the URL and is restored on load and `popstate`.
- **Header / footer** (`Base.astro`): brand, category links, search icon, mobile Menu toggle. Footer holds the store note, categories and WhatsApp/search links. Reply hours and WhatsApp number come from config; no GST or policy claims are shown until confirmed.

## Motion and accessibility

- Transitions are 150–250ms and animate only `transform` and `opacity` (plus border/background colour for hover). `prefers-reduced-motion` disables sheet and colour transitions.
- Focus uses `--focus-ring` (deep pine outline plus soft halo). Focus is trapped inside the mobile filter sheet; Escape and backdrop click close it and restore focus.
- Touch targets are at least 44px; inputs are 16px to prevent iOS zoom; sheets use `dvh` and safe-area insets. Horizontal overflow is asserted at 360, 390, 768, 1280 and 1920 in Playwright.

## Cart, checkout and order pages

- **Add → stepper:** every published, available, priced variant has a slot rendered as hidden Add / Check availability / quantity stepper states. Adding from a card or product page switches that slot to a stepper in place; the cart is stored in `localStorage` (`bath-studio.cart.v1`).
- **Cart layer:** below `64rem` it is a bottom sheet anchored to the bottom edge with a sticky phone bar (`< 48rem`, hidden on wider screens) showing item count, total and View cart. From `64rem` it becomes a right-hand drawer (`min(27rem, 100vw)`). Both trap focus, lock body scroll, close on Escape and backdrop click, and restore focus.
- **Live revalidation:** visible cards, product slots, cart lines and checkout lines fetch `/api/catalogue/availability` for prices and availability. Unavailable items hide Add and show Check availability (WhatsApp). Responses are ignored if stale.
- **Checkout (`/checkout`, noindex):** one screen — summary list with Edit cart, name, mobile number, PIN code, optional note and GSTIN, and “Send order on WhatsApp”. The form draft lives in `sessionStorage`; the retry idempotency key lives in `sessionStorage` and is cleared only once `/checkout/confirmed` has been shown. Price changes return 409 `price_changed`, update the cart's price snapshots, and require a second confirmation click. 409 `items_unavailable` marks affected lines with Remove only. 429 shows the wait time; 400 maps field errors; 500/network errors keep the cart and draft.
- **Confirmation (`/checkout/confirmed`, noindex):** shown after the worker saves the order; in the same tab it navigates to `https://wa.me/<number>?text=<message>` after 450ms, with “Open WhatsApp” and “Copy message” as fallbacks if the handoff does not happen. The cart, draft and key are cleared once this page has been shown.
- **Public order page (`/o/<token>`, noindex, no-store):** long random token; shows item photo, code, finish, size, quantity and price, total and status. Never renders customer name, phone, PIN, note or GSTIN. Server-rendered `og:title` (order number + total) and `og:image` (absolute first item photo) let WhatsApp preview it. Low-res photos sit at natural size with the existing caption. Unknown tokens return a real 404.
- **Admin (`/admin`, noindex, no-store):** private order list (contact details visible to admin only), per-order status select (new → contacted → availability confirmed → payment link sent → paid → dispatched → delivered / cancelled / refunded), variant search by code or title, and one availability switch per variant. `/admin/login` signs in with the admin password: the Worker sets an `HttpOnly; Secure; SameSite=Strict` HMAC-signed session cookie for 24 hours; `/admin/logout` clears it. Signed-out pages redirect to login, admin APIs return 401, login is rate-limited per IP, and state-changing calls require same-origin. Cloudflare Access JWT verification remains available when `ACCESS_TEAM_DOMAIN`/`ACCESS_AUD` are set. With neither a password nor Access configured, admin fails closed with 503 — it never falls back to open access.
- **WhatsApp order message:** order link first, then order number, item codes and quantities (up to five lines plus “+N more”), total, and “Please confirm availability.”

