import { z } from 'zod';
import { ORDER_STATUSES, type OrderStatus } from './db/schema';
import {
  GSTIN_PATTERN,
  ORDER_NAME_MAX,
  ORDER_NOTE_MAX,
  hasLetter,
  normalizeGstin,
  normalizeName,
  normalizePhone,
  normalizePin,
  type NormalizedCustomer,
} from './contact';
import { formatPaise } from './money';

export { ORDER_NAME_MAX, ORDER_NOTE_MAX, GSTIN_PATTERN };
export type { NormalizedCustomer };

export const ORDER_MAX_LINES = 50;
export const ORDER_MAX_QTY = 99;
export const ORDER_LISTED_ITEMS = 5;

export const customerInputSchema = z.object({
  name: z
    .string()
    .max(200)
    .transform(normalizeName)
    .refine((value) => value.length >= 2, 'Enter your name.')
    .refine((value) => value.length <= ORDER_NAME_MAX, 'Name is too long.')
    .refine(hasLetter, 'Enter your name.'),
  phone: z
    .string()
    .max(32)
    .transform(normalizePhone)
    .refine((value) => /^[6-9]\d{9}$/.test(value), 'Enter a 10-digit mobile number.'),
  pin: z
    .string()
    .max(16)
    .transform(normalizePin)
    .refine((value) => /^[1-9]\d{5}$/.test(value), 'Enter a 6-digit PIN code.'),
  note: z
    .string()
    .max(ORDER_NOTE_MAX, `Keep the note under ${ORDER_NOTE_MAX} characters.`)
    .optional()
    .default('')
    .transform((value) => value.trim())
    .transform((value) => (value === '' ? undefined : value)),
  gstin: z
    .string()
    .max(32)
    .optional()
    .default('')
    .transform(normalizeGstin)
    .refine(
      (value) => value === '' || GSTIN_PATTERN.test(value),
      'Enter a 15-character GSTIN or leave it blank.',
    )
    .transform((value) => (value === '' ? undefined : value)),
});

export const orderLineInputSchema = z.object({
  variantId: z.number().int().positive(),
  quantity: z.number().int().min(1).max(ORDER_MAX_QTY),
  expectedPricePaise: z.number().int().positive(),
});

export const createOrderInputSchema = z.object({
  items: z
    .array(orderLineInputSchema)
    .min(1, 'Your cart is empty.')
    .max(ORDER_MAX_LINES, `An order can have up to ${ORDER_MAX_LINES} lines.`)
    .refine(
      (items) => new Set(items.map((item) => item.variantId)).size === items.length,
      'Each item can appear only once.',
    ),
  customer: customerInputSchema,
});

export type CreateOrderInput = z.infer<typeof createOrderInputSchema>;
export type OrderLineInput = z.infer<typeof orderLineInputSchema>;

export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(8, 'Idempotency key is missing.')
  .max(100, 'Idempotency key is too long.');

export const orderStatusSchema = z.enum(ORDER_STATUSES);
export const availabilityInputSchema = z.object({ available: z.boolean() });

export interface OrderIssue {
  path: string;
  message: string;
}

export function issuesFromZod(error: z.ZodError): OrderIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
}

/** Customer-safe display labels for order statuses. */
export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  new: 'Order saved',
  contacted: 'Team contacted you',
  availability_confirmed: 'Availability confirmed',
  payment_link_sent: 'Payment link sent',
  paid: 'Payment received',
  dispatched: 'Dispatched',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  refunded: 'Refunded',
};

/** Public image path, matching scripts/export-catalogue.ts. */
export function publicImagePath(code: string, r2Key: string | null | undefined): string | null {
  if (!r2Key) return null;
  const ext = r2Key.toLowerCase().endsWith('.png') ? 'png' : 'jpg';
  const safeCode = code
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `/images/products/${safeCode}.${ext}`;
}

const ORDER_NUMBER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function randomToken(bytes = 32): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  let binary = '';
  for (const byte of buffer) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Human-readable order number, e.g. BS-261223-7K2M. */
export function generateOrderNumber(now: Date = new Date()): string {
  const year = String(now.getUTCFullYear()).slice(-2);
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = String(now.getUTCDate()).padStart(2, '0');
  const random = new Uint8Array(4);
  crypto.getRandomValues(random);
  const suffix = Array.from(random, (byte) => ORDER_NUMBER_ALPHABET[byte % ORDER_NUMBER_ALPHABET.length]).join('');
  return `BS-${year}${month}${day}-${suffix}`;
}

export interface PricedCartLine {
  variantId: number;
  quantity: number;
  unitPricePaise: number;
}

export function orderTotalPaise(lines: PricedCartLine[]): number {
  return lines.reduce((sum, line) => sum + line.unitPricePaise * line.quantity, 0);
}

export function orderItemCount(lines: { quantity: number }[]): number {
  return lines.reduce((sum, line) => sum + line.quantity, 0);
}

/** One-line summary of an order, used in OG descriptions and admin. */
export function summariseOrder(orderNumber: string, totalPaise: number, itemCount: number): string {
  return `Order ${orderNumber} · ${itemCount} ${itemCount === 1 ? 'item' : 'items'} · ${formatPaise(totalPaise)}`;
}
