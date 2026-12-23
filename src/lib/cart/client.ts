import {
  addToCart,
  applyLiveUpdates,
  getCartCount,
  getCartItems,
  getCartQuantity,
  getCartTotalPaise,
  removeFromCart,
  setCartQuantity,
  subscribeCart,
  type CartItem,
} from './store';
import { formatPaise } from '../money';

let initialized = false;
let sheetOpen = false;
let lastFocused: HTMLElement | null = null;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toInt(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function sheetEl(): HTMLElement | null {
  return document.getElementById('cart-sheet');
}

function backdropEl(): HTMLElement | null {
  return document.getElementById('cart-backdrop');
}

function setStatus(message: string, tone: 'muted' | 'error' = 'muted'): void {
  const status = document.getElementById('cart-status');
  if (!status) return;
  status.textContent = message;
  status.dataset.tone = tone;
}

function itemImageHtml(item: CartItem): string {
  if (item.imageUrl) {
    const width = item.imageWidth ?? 800;
    const height = item.imageHeight ?? 600;
    const max = item.imageWidth ? ` style="--img-max: ${item.imageWidth}px"` : '';
    return `<img src="${escapeHtml(item.imageUrl)}" alt="" width="${width}" height="${height}" loading="lazy" decoding="async"${max}>`;
  }
  return `<svg class="cart-line__placeholder" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true"><rect x="3" y="3" width="18" height="18"/><circle cx="12" cy="13" r="3"/></svg>`;
}

function lineHtml(item: CartItem): string {
  const code = escapeHtml(item.code);
  const meta = [item.code, item.finish, item.size].filter((value): value is string => Boolean(value));
  const title = escapeHtml(item.title);
  const slug = encodeURIComponent(item.slug);
  return `<li class="cart-line${item.available ? '' : ' cart-line--unavailable'}" data-cart-line data-variant-id="${item.variantId}">
    <div class="cart-line__media">${itemImageHtml(item)}</div>
    <div class="cart-line__main">
      <div class="cart-line__top">
        <a class="cart-line__title" href="/p/${slug}">${title}</a>
        <p class="cart-line__total price">${escapeHtml(formatPaise(item.pricePaise * item.quantity))}</p>
      </div>
      <p class="cart-line__meta">${escapeHtml(meta.join(' · '))}</p>
      <p class="cart-line__unit">${escapeHtml(formatPaise(item.pricePaise))} each</p>
      <div class="cart-line__controls">
        <div class="stepper stepper--cart" role="group" aria-label="Quantity for ${code}">
          <button type="button" data-cart-dec aria-label="Decrease quantity of ${code}">−</button>
          <span class="stepper__value" aria-live="polite">${item.quantity}</span>
          <button type="button" data-cart-inc aria-label="Increase quantity of ${code}">+</button>
        </div>
        <button class="cart-line__remove" type="button" data-cart-remove aria-label="Remove ${code} from cart">Remove</button>
      </div>
      ${item.available ? '' : '<p class="cart-line__warn">Currently unavailable. Remove it to continue.</p>'}
    </div>
  </li>`;
}

function renderCart(): void {
  const items = getCartItems();
  const count = getCartCount(items);
  const total = getCartTotalPaise(items);
  const hasUnavailable = items.some((item) => !item.available);

  document.querySelectorAll<HTMLElement>('[data-cart-count]').forEach((badge) => {
    badge.textContent = String(count);
    badge.hidden = count === 0;
  });

  const cartOpen = document.getElementById('cart-open');
  if (cartOpen) {
    cartOpen.setAttribute(
      'aria-label',
      count === 0 ? 'Open cart, empty' : `Open cart, ${count} ${count === 1 ? 'item' : 'items'}`,
    );
  }

  const showBar = count > 0 && document.body.dataset.cartBar !== 'off';
  const bar = document.getElementById('cart-bar');
  if (bar) bar.hidden = !showBar;
  document.body.classList.toggle('has-cart-bar', showBar);

  const barCount = document.getElementById('cart-bar-count');
  if (barCount) barCount.textContent = `${count} ${count === 1 ? 'item' : 'items'}`;
  const barTotal = document.getElementById('cart-bar-total');
  if (barTotal) barTotal.textContent = formatPaise(total);

  const titleCount = document.getElementById('cart-title-count');
  if (titleCount) titleCount.textContent = count === 0 ? '' : ` (${count})`;

  const linesEl = document.getElementById('cart-lines');
  const emptyEl = document.getElementById('cart-empty');
  const footEl = document.getElementById('cart-foot');

  if (linesEl) {
    linesEl.innerHTML = items.map(lineHtml).join('');
  }
  if (emptyEl) emptyEl.hidden = items.length > 0;
  if (footEl) footEl.hidden = items.length === 0;

  const subtotal = document.getElementById('cart-subtotal');
  if (subtotal) subtotal.textContent = formatPaise(total);

  const checkout = document.getElementById('cart-checkout');
  const problem = document.getElementById('cart-problem');
  if (checkout) checkout.hidden = hasUnavailable;
  if (problem) problem.hidden = !hasUnavailable;
}

let slotObserver: IntersectionObserver | null = null;
const pendingSlotIds = new Set<number>();
let slotFlushTimer: number | null = null;

function scheduleSlotRevalidation(delay = 60): void {
  if (slotFlushTimer !== null) return;
  slotFlushTimer = window.setTimeout(() => {
    slotFlushTimer = null;
    void flushSlotRevalidation();
  }, delay);
}

/** Marks slots whose live check failed so they can be observed again on reconnect. */
function releaseFailedSlots(ids: number[]): void {
  for (const id of ids) {
    document
      .querySelectorAll<HTMLElement>(`[data-cart-slot][data-variant-id="${id}"]`)
      .forEach((slot) => {
        if (slot.dataset.qtyInput) return;
        slotObserver?.unobserve(slot);
        delete slot.dataset.cartObserved;
      });
  }
}

/**
 * Fetches live price/availability for visible catalogue cards (one batched
 * request) and updates the reserved price area and Add / Check buttons.
 * Product pages run their own richer revalidation.
 */
async function flushSlotRevalidation(): Promise<void> {
  if (pendingSlotIds.size === 0) return;
  const ids = [...pendingSlotIds].slice(0, 100);
  for (const id of ids) pendingSlotIds.delete(id);

  try {
    const response = await fetch(
      `/api/catalogue/availability?variantIds=${encodeURIComponent(ids.join(','))}`,
      { headers: { accept: 'application/json' } },
    );
    if (!response.ok) throw new Error(`Availability check failed with ${response.status}`);
    const data = (await response.json()) as {
      variants?: Array<{
        id: number;
        found?: boolean;
        effectivePricePaise?: number | null;
        available?: boolean;
      }>;
    };
    const byId = new Map((data.variants ?? []).map((variant) => [variant.id, variant]));

    for (const id of ids) {
      const live = byId.get(id);
      const slots = document.querySelectorAll<HTMLElement>(
        `[data-cart-slot][data-variant-id="${id}"]`,
      );
      slots.forEach((slot) => {
        if (slot.dataset.qtyInput) return;
        slot.dataset.cartChecked = 'true';
        slot.dataset.available = String(Boolean(live?.found) && live?.available === true);
        const price = live?.effectivePricePaise;
        if (typeof price === 'number' && price > 0) {
          slot.dataset.pricePaise = String(price);
          const card = slot.closest<HTMLElement>('.product-card');
          const priceEl = card?.querySelector<HTMLElement>('[data-slot-price]');
          if (priceEl) priceEl.textContent = formatPaise(price);
          if (card?.hasAttribute('data-price')) card.dataset.price = String(price);
        }
      });
    }
    syncCartSlots();
  } catch {
    // Offline or blocked: keep the server-rendered price and availability.
    releaseFailedSlots(ids);
  }

  if (pendingSlotIds.size > 0) scheduleSlotRevalidation();
}

function ensureSlotObserver(): void {
  if (typeof IntersectionObserver === 'undefined') return;
  if (!slotObserver) {
    slotObserver = new IntersectionObserver(
      (entries) => {
        let queued = false;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const slot = entry.target as HTMLElement;
          if (slot.dataset.qtyInput || slot.dataset.cartChecked === 'true') continue;
          const id = toInt(slot.dataset.variantId);
          if (!id) continue;
          pendingSlotIds.add(id);
          queued = true;
        }
        if (queued) scheduleSlotRevalidation();
      },
      { rootMargin: '200px 0px' },
    );
  }

  document.querySelectorAll<HTMLElement>('[data-cart-slot]').forEach((slot) => {
    if (slot.dataset.cartObserved === 'true') return;
    slot.dataset.cartObserved = 'true';
    slotObserver?.observe(slot);
  });
}

export function syncCartSlots(): void {
  document.querySelectorAll<HTMLElement>('[data-cart-slot]').forEach((slot) => {
    const variantId = toInt(slot.dataset.variantId);
    if (!variantId) return;
    const quantity = getCartQuantity(variantId);
    const add = slot.querySelector<HTMLElement>('[data-cart-add]');
    const check = slot.querySelector<HTMLElement>('[data-cart-check]');
    const stepper = slot.querySelector<HTMLElement>('[data-cart-stepper]');
    const value = stepper?.querySelector<HTMLElement>('[data-cart-qty]');
    const available = slot.dataset.available === 'true';
    const code = slot.dataset.code ?? '';

    if (stepper) stepper.hidden = quantity === 0;
    if (value) value.textContent = String(quantity);

    if (quantity > 0) {
      if (add) add.hidden = true;
      if (check) check.hidden = true;
      stepper?.setAttribute('aria-label', `Quantity of ${code} in cart`);
    } else {
      if (add) add.hidden = !available;
      if (check) check.hidden = available;
      stepper?.setAttribute('aria-label', `Quantity of ${code}`);
    }

    const pickerId = slot.dataset.cartPicker;
    if (pickerId) {
      const picker = document.getElementById(pickerId);
      if (picker) picker.hidden = quantity > 0;
    }
    const inCartId = slot.dataset.cartIncart;
    if (inCartId) {
      const inCart = document.getElementById(inCartId);
      if (inCart) inCart.hidden = quantity === 0;
    }
  });

  document.querySelectorAll<HTMLElement>('[data-cart-line]').forEach((line) => {
    // Lines are rendered by renderCart; nothing else to sync here.
    void line;
  });

  ensureSlotObserver();
}

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((element) => element.offsetParent !== null && !element.hidden);
}

export function openCart(opener?: HTMLElement | null): void {
  const sheet = sheetEl();
  if (!sheet || sheetOpen) return;
  lastFocused = opener ?? (document.activeElement as HTMLElement | null);
  sheetOpen = true;
  sheet.dataset.open = 'true';
  const backdrop = backdropEl();
  if (backdrop) {
    backdrop.hidden = false;
    requestAnimationFrame(() => {
      backdrop.dataset.open = 'true';
    });
  }
  document.body.style.overflow = 'hidden';
  document.querySelectorAll<HTMLElement>('[data-cart-open]').forEach((button) => {
    if (button.hasAttribute('aria-expanded')) button.setAttribute('aria-expanded', 'true');
  });

  renderCart();
  window.setTimeout(() => {
    const focusTarget = document.getElementById('cart-close') ?? sheet;
    focusTarget.focus();
  }, 20);

  if (getCartItems().length > 0) {
    setStatus('Checking live prices and availability…');
    void revalidateCart().then((result) => {
      if (!sheetOpen) return;
      if (!result.ok) {
        setStatus('Live prices could not be checked. Showing last known prices.', 'error');
      } else if (result.priceChanged > 0 || result.availabilityChanged > 0) {
        const parts: string[] = [];
        if (result.priceChanged > 0) parts.push('Prices updated from the live catalogue.');
        if (result.availabilityChanged > 0) parts.push('Availability updated.');
        setStatus(parts.join(' '), 'muted');
      } else {
        setStatus('');
      }
    });
  } else {
    setStatus('');
  }
}

export function closeCart(): void {
  const sheet = sheetEl();
  if (!sheet || !sheetOpen) return;
  sheetOpen = false;
  sheet.dataset.open = 'false';
  const backdrop = backdropEl();
  if (backdrop) {
    backdrop.dataset.open = 'false';
    window.setTimeout(() => {
      if (!sheetOpen && backdrop.dataset.open === 'false') backdrop.hidden = true;
    }, 260);
  }
  document.body.style.overflow = '';
  document.querySelectorAll<HTMLElement>('[data-cart-open]').forEach((button) => {
    if (button.hasAttribute('aria-expanded')) button.setAttribute('aria-expanded', 'false');
  });
  if (lastFocused && document.contains(lastFocused)) {
    lastFocused.focus();
  }
  lastFocused = null;
}

export async function revalidateCart(): Promise<{
  ok: boolean;
  priceChanged: number;
  availabilityChanged: number;
}> {
  const items = getCartItems();
  if (items.length === 0) return { ok: true, priceChanged: 0, availabilityChanged: 0 };

  try {
    const ids = items.map((item) => item.variantId).join(',');
    const response = await fetch(`/api/catalogue/availability?variantIds=${encodeURIComponent(ids)}`, {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`Availability check failed with ${response.status}`);
    const data = (await response.json()) as {
      variants?: Array<{
        id: number;
        found?: boolean;
        effectivePricePaise?: number | null;
        available?: boolean;
      }>;
    };
    const byId = new Map((data.variants ?? []).map((variant) => [variant.id, variant]));
    const updates = items.map((item) => {
      const live = byId.get(item.variantId);
      if (!live || !live.found) {
        return { variantId: item.variantId, available: false, pricePaise: null };
      }
      return {
        variantId: item.variantId,
        available: Boolean(live.available),
        pricePaise:
          typeof live.effectivePricePaise === 'number' && live.effectivePricePaise > 0
            ? live.effectivePricePaise
            : null,
      };
    });
    const changed = applyLiveUpdates(updates);
    return { ok: true, ...changed };
  } catch {
    return { ok: false, priceChanged: 0, availabilityChanged: 0 };
  }
}

function handleAdd(slot: HTMLElement): void {
  const variantId = toInt(slot.dataset.variantId);
  if (!variantId) return;

  let quantity = 1;
  const qtyInputId = slot.dataset.qtyInput;
  if (qtyInputId) {
    const input = document.getElementById(qtyInputId) as HTMLInputElement | null;
    const parsed = Number.parseInt(input?.value ?? '1', 10);
    if (Number.isFinite(parsed)) quantity = Math.min(99, Math.max(1, parsed));
  }

  addToCart(
    {
      variantId,
      slug: slot.dataset.slug ?? '',
      code: slot.dataset.code ?? '',
      title: slot.dataset.title ?? '',
      finish: slot.dataset.finish || null,
      size: slot.dataset.size || null,
      pricePaise: toInt(slot.dataset.pricePaise) ?? 0,
      imageUrl: slot.dataset.image || null,
      imageWidth: toInt(slot.dataset.imageWidth),
      imageHeight: toInt(slot.dataset.imageHeight),
    },
    quantity,
  );
}

function variantIdFromEventTarget(target: Element): number | null {
  const holder = target.closest<HTMLElement>('[data-cart-line], [data-cart-slot]');
  return holder ? toInt(holder.dataset.variantId) : null;
}

function restoreLineFocus(action: string | null, variantId: number | null): void {
  if (!action || !variantId) return;
  const button = document.querySelector<HTMLElement>(
    `[data-cart-line][data-variant-id="${variantId}"] [data-cart-${action}]`,
  );
  if (button) {
    button.focus();
  } else {
    document.getElementById('cart-close')?.focus();
  }
}

function handleClick(event: MouseEvent): void {
  const target = event.target as Element | null;
  if (!target) return;

  const openTrigger = target.closest<HTMLElement>('[data-cart-open]');
  if (openTrigger) {
    event.preventDefault();
    openCart(openTrigger);
    return;
  }

  const closeTrigger = target.closest<HTMLElement>('#cart-close, #cart-backdrop');
  if (closeTrigger) {
    event.preventDefault();
    closeCart();
    return;
  }

  const addButton = target.closest<HTMLElement>('[data-cart-add]');
  if (addButton) {
    const slot = addButton.closest<HTMLElement>('[data-cart-slot]');
    if (!slot) return;
    event.preventDefault();
    handleAdd(slot);
    return;
  }

  const dec = target.closest<HTMLElement>('[data-cart-dec]');
  const inc = target.closest<HTMLElement>('[data-cart-inc]');
  const remove = target.closest<HTMLElement>('[data-cart-remove]');

  if (dec || inc) {
    event.preventDefault();
    const variantId = variantIdFromEventTarget(dec ?? inc!);
    if (!variantId) return;
    const inLines = Boolean((dec ?? inc!).closest('[data-cart-line]'));
    const current = getCartQuantity(variantId);
    const next = inc ? Math.min(99, current + 1) : current - 1;
    if (next === current) return;
    if (inLines) {
      restoreLineFocus(inc ? 'inc' : 'dec', variantId);
    }
    setCartQuantity(variantId, next);
    if (inLines) {
      window.requestAnimationFrame(() => restoreLineFocus(inc ? 'inc' : 'dec', variantId));
    }
    return;
  }

  if (remove) {
    event.preventDefault();
    const variantId = variantIdFromEventTarget(remove);
    if (!variantId) return;
    removeFromCart(variantId);
    document.getElementById('cart-close')?.focus();
  }
}

function handleKeydown(event: KeyboardEvent): void {
  const sheet = sheetEl();
  if (!sheet || !sheetOpen) return;

  if (event.key === 'Escape') {
    event.preventDefault();
    closeCart();
    return;
  }
  if (event.key !== 'Tab') return;

  const items = focusables(sheet);
  if (items.length === 0) {
    event.preventDefault();
    sheet.focus();
    return;
  }
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const active = document.activeElement as HTMLElement | null;

  if (!active || !sheet.contains(active)) {
    event.preventDefault();
    first.focus();
    return;
  }
  if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

export function initCart(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  syncCartSlots();
  renderCart();

  subscribeCart(() => {
    renderCart();
    syncCartSlots();
  });

  document.addEventListener('click', handleClick);
  document.addEventListener('keydown', handleKeydown);
  window.addEventListener('online', () => {
    syncCartSlots();
    if (sheetOpen) void revalidateCart();
  });

  // Re-render when the cart sheet's own controls change while keeping status text.
  window.addEventListener('cart:change', () => {
    if (!sheetOpen) return;
    // Status is set by explicit actions; clear stale "unavailable" warnings after removal.
    if (getCartItems().every((item) => item.available)) {
      const status = document.getElementById('cart-status');
      if (status && status.textContent?.startsWith('Live prices could not')) return;
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => initCart());
} else {
  initCart();
}
