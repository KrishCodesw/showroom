# Prompts for OpenCode (paste one at a time, start a new session per phase)

## Kickoff
Read AGENTS.md, then inspect data/raw. Do not write app code yet. Give me: (1) data problems you can measure, with counts, (2) the D1 schema, (3) folder structure, (4) URL scheme, (5) questions that block you. Save as PLAN.md and stop.

## Phase 1: Foundation and import
Read AGENTS.md, PLAN.md, PROGRESS.md. Set up the project, schema, migrations and an idempotent importer with a validation report. Test duplicates, blank price, flags, and running it twice. Stop.

## Phase 2: Design system
Build tokens, type, buttons, stepper, swatches, product card, bottom sheet and all states on a /styleguide page using real imported products, including ugly ones (long name, low-res photo, unavailable). Screenshot at 360, 768, 1280. Critique your own screenshots against section 5, fix, and stop for my approval.

## Phase 3: Catalogue
Home, category, product, search and filters, using only the approved components. Meet section 6 and 7. Report measured numbers. Stop.

## Phase 4: Cart and WhatsApp checkout
Read AGENTS.md section 8. Build cart, checkout form, order saving, order page, WhatsApp handoff and confirmation page. No payment gateway. Playwright tests: successful order, double tap, changed price, item made unavailable while in cart, save failure, long cart, order page leaks no personal data. Give me a staging link so I can test the handoff and link preview on a real Android phone and iPhone. Stop.

## Phase 5: Admin
Protected product editing, bulk upload with preview, image upload, publish/unpublish, orders and statuses. Stop.

## Phase 6: Launch readiness
SEO, analytics, error logging, Lighthouse check in CI, backups, deploy to staging. Audit every item in AGENTS.md and list pass/fail with evidence.

## Review prompt (run after each phase, in a fresh session)
Act as a strict reviewer of the last phase against AGENTS.md. Use the app at 360px like a first-time buyer. List bugs, rule violations and anything that looks templated, worst first, with file and line. Do not fix until I approve.
