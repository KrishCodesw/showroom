import { formatPaise } from '../money';

export interface CartItem {
  variantId: number;
  slug: string;
  code: string;
  title: string;
  finish: string | null;
  size: string | null;
  pricePaise: number;
  imageUrl: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  quantity: number;
  available: boolean;
}

export type NewCartItem = Omit<CartItem, 'quantity' | 'available'>;

export const CART_STORAGE_KEY = 'bath-studio.cart.v1';
export const CART_MAX_LINES = 50;
export const CART_MAX_QTY = 99;

type Listener = (items: CartItem[]) => void;

const listeners = new Set<Listener>();
let memoryItems: CartItem[] | null = null;

function clampQty(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(CART_MAX_QTY, Math.max(1, Math.trunc(value)));
}

function sanitizeItem(raw: unknown): CartItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const variantId = typeof record.variantId === 'number' ? Math.trunc(record.variantId) : NaN;
  const pricePaise = typeof record.pricePaise === 'number' ? Math.trunc(record.pricePaise) : NaN;
  const quantity = typeof record.quantity === 'number' ? clampQty(record.quantity) : 1;
  if (!Number.isInteger(variantId) || variantId <= 0) return null;
  if (!Number.isInteger(pricePaise) || pricePaise <= 0) return null;
  if (typeof record.code !== 'string' || record.code.trim() === '') return null;
  if (typeof record.slug !== 'string' || record.slug.trim() === '') return null;
  if (typeof record.title !== 'string' || record.title.trim() === '') return null;

  const toText = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() !== '' ? value : null;
  const toDimension = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : null;

  const imageUrl = toText(record.imageUrl);
  return {
    variantId,
    slug: record.slug,
    code: record.code,
    title: record.title,
    finish: toText(record.finish),
    size: toText(record.size),
    pricePaise,
    imageUrl,
    imageWidth: imageUrl ? toDimension(record.imageWidth) : null,
    imageHeight: imageUrl ? toDimension(record.imageHeight) : null,
    quantity,
    available: record.available !== false,
  };
}

function readStorage(): CartItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(CART_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)
        ? (parsed as { items: unknown[] }).items
        : [];
    const seen = new Set<number>();
    const items: CartItem[] = [];
    for (const entry of list) {
      const item = sanitizeItem(entry);
      if (!item || seen.has(item.variantId)) continue;
      seen.add(item.variantId);
      items.push(item);
      if (items.length >= CART_MAX_LINES) break;
    }
    return items;
  } catch {
    return [];
  }
}

function writeStorage(items: CartItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify({ version: 1, items }));
  } catch {
    // Storage can be unavailable (private mode, quota). The in-memory cart still works.
  }
}

function current(): CartItem[] {
  if (memoryItems === null) memoryItems = readStorage();
  return memoryItems;
}

function notify(): void {
  const items = current();
  writeStorage(items);
  const copy = items.map((item) => ({ ...item }));
  for (const listener of listeners) listener(copy);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('cart:change', { detail: { items: copy } }));
  }
}

export function getCartItems(): CartItem[] {
  return current().map((item) => ({ ...item }));
}

export function getCartCount(items: CartItem[] = current()): number {
  return items.reduce((sum, item) => sum + item.quantity, 0);
}

export function getCartTotalPaise(items: CartItem[] = current()): number {
  return items.reduce((sum, item) => sum + item.pricePaise * item.quantity, 0);
}

export function getCartQuantity(variantId: number): number {
  return current().find((item) => item.variantId === variantId)?.quantity ?? 0;
}

export function addToCart(item: NewCartItem, quantity = 1): void {
  const items = current();
  const qty = clampQty(quantity);
  const existing = items.find((entry) => entry.variantId === item.variantId);
  if (existing) {
    existing.quantity = qty;
  } else {
    if (items.length >= CART_MAX_LINES) return;
    items.push({ ...item, quantity: qty, available: true });
  }
  notify();
}

export function setCartQuantity(variantId: number, quantity: number): void {
  const items = current();
  const index = items.findIndex((item) => item.variantId === variantId);
  if (index === -1) return;
  if (quantity <= 0) {
    items.splice(index, 1);
  } else {
    items[index]!.quantity = clampQty(quantity);
  }
  notify();
}

export function removeFromCart(variantId: number): void {
  const items = current();
  const index = items.findIndex((item) => item.variantId === variantId);
  if (index === -1) return;
  items.splice(index, 1);
  notify();
}

export function clearCart(): void {
  const items = current();
  if (items.length === 0) {
    writeStorage([]);
    return;
  }
  items.length = 0;
  notify();
}

export interface LiveVariantUpdate {
  variantId: number;
  available: boolean;
  pricePaise: number | null;
}

/** Applies live D1 prices/availability to stored cart lines. */
export function applyLiveUpdates(updates: LiveVariantUpdate[]): { priceChanged: number; availabilityChanged: number } {
  const items = current();
  const byId = new Map(updates.map((update) => [update.variantId, update]));
  let priceChanged = 0;
  let availabilityChanged = 0;

  for (const item of items) {
    const update = byId.get(item.variantId);
    if (!update) continue;
    if (update.pricePaise !== null && update.pricePaise !== item.pricePaise && update.pricePaise > 0) {
      item.pricePaise = update.pricePaise;
      priceChanged += 1;
    }
    if (update.available !== item.available) {
      item.available = update.available;
      availabilityChanged += 1;
    }
  }

  if (priceChanged > 0 || availabilityChanged > 0) notify();
  return { priceChanged, availabilityChanged };
}

export function subscribeCart(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function reloadCartFromStorage(): void {
  memoryItems = readStorage();
  notify();
}

export function formatCartPrice(paise: number): string {
  return formatPaise(paise);
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== CART_STORAGE_KEY) return;
    memoryItems = readStorage();
    const copy = getCartItems();
    for (const listener of listeners) listener(copy);
    window.dispatchEvent(new CustomEvent('cart:change', { detail: { items: copy } }));
  });
}
