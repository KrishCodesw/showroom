/**
 * Browser storage keys and shapes shared by /checkout and /checkout/confirmed.
 * Cart lines live in localStorage; the form draft, idempotency key and last
 * order handoff live in localStorage/sessionStorage so a refresh keeps them.
 */

export const CHECKOUT_DRAFT_KEY = 'bath-studio.checkout-draft.v1';
export const CHECKOUT_KEY_STORAGE = 'bath-studio.checkout-key.v1';
export const LAST_ORDER_KEY = 'bath-studio.last-order.v1';

export interface StoredLastOrder {
  number: string;
  token: string;
  url: string;
  status: string;
  totalPaise: number;
  itemCount: number;
  createdAt: string;
  whatsappUrl: string;
  message: string;
  /** True only for the first visit to the confirmation page after saving. */
  autoOpen: boolean;
  /** Clear the cart/draft once, when the confirmation page is first shown. */
  pendingClear?: boolean;
  savedAt: number;
}

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,120}$/;
const ORDER_NUMBER_PATTERN = /^BS-\d{6}-[A-Z0-9]{2,8}$/;

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function isWhatsappUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'wa.me';
  } catch {
    return false;
  }
}

export function isStoredLastOrder(raw: unknown): raw is StoredLastOrder {
  if (!raw || typeof raw !== 'object') return false;
  const data = raw as Record<string, unknown>;
  return (
    typeof data.number === 'string' &&
    ORDER_NUMBER_PATTERN.test(data.number) &&
    typeof data.token === 'string' &&
    TOKEN_PATTERN.test(data.token) &&
    isHttpUrl(data.url) &&
    typeof data.status === 'string' &&
    typeof data.totalPaise === 'number' &&
    Number.isInteger(data.totalPaise) &&
    data.totalPaise > 0 &&
    typeof data.itemCount === 'number' &&
    Number.isInteger(data.itemCount) &&
    data.itemCount > 0 &&
    typeof data.createdAt === 'string' &&
    isWhatsappUrl(data.whatsappUrl) &&
    typeof data.message === 'string' &&
    data.message.length > 0 &&
    typeof data.savedAt === 'number'
  );
}

export function readLastOrder(): StoredLastOrder | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(LAST_ORDER_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isStoredLastOrder(parsed)) return null;
    return {
      ...parsed,
      autoOpen: parsed.autoOpen === true,
      pendingClear: parsed.pendingClear === true,
    };
  } catch {
    return null;
  }
}

export function writeLastOrder(order: StoredLastOrder): void {
  window.localStorage.setItem(LAST_ORDER_KEY, JSON.stringify(order));
}

export function clearCheckoutDraft(): void {
  try {
    window.sessionStorage.removeItem(CHECKOUT_DRAFT_KEY);
  } catch {
    // Storage may be unavailable; nothing else to clear.
  }
}

export function clearCheckoutKey(): void {
  try {
    window.sessionStorage.removeItem(CHECKOUT_KEY_STORAGE);
  } catch {
    // Storage may be unavailable.
  }
}
