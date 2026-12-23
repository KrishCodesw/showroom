import type { OrderStatus } from './db/schema';

/** Admin-facing status labels. */
export const ADMIN_STATUS_LABELS: Record<OrderStatus, string> = {
  new: 'New',
  contacted: 'Contacted',
  availability_confirmed: 'Availability confirmed',
  payment_link_sent: 'Payment link sent',
  paid: 'Paid',
  dispatched: 'Dispatched',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  refunded: 'Refunded',
};

const dateFormatter = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
});

/** Formats a millisecond timestamp in IST for order pages and admin. */
export function formatOrderDate(timestampMs: number): string {
  try {
    return `${dateFormatter.format(new Date(timestampMs))} IST`;
  } catch {
    return new Date(timestampMs).toISOString();
  }
}

/** Resolves a site-relative path to an absolute URL; null if siteUrl is unusable. */
export function absoluteUrl(path: string, siteUrl: string): string | null {
  try {
    return new URL(path, siteUrl).toString();
  } catch {
    return null;
  }
}
