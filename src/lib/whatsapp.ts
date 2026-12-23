import { formatPaise } from './money';

export interface WhatsappMessageInput {
  storeName: string;
  title: string;
  code: string;
  url: string;
}

/** Builds a wa.me link with a URL-encoded message. The number is E.164 digits only. */
export function buildWhatsappUrl(number: string, message: string): string {
  const digits = number.replace(/\D/g, '');
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

/** Prefilled product enquiry: store, product title, code and link. */
export function buildProductEnquiryMessage({ storeName, title, code, url }: WhatsappMessageInput): string {
  return `Hello ${storeName}, please check availability for ${title} (code ${code}).\n${url}`;
}

export function buildProductEnquiryUrl(number: string, input: WhatsappMessageInput): string {
  return buildWhatsappUrl(number, buildProductEnquiryMessage(input));
}

export interface OrderMessageLine {
  code: string;
  quantity: number;
}

export interface OrderWhatsappMessageInput {
  orderUrl: string;
  orderNumber: string;
  lines: OrderMessageLine[];
  totalPaise: number;
  /** Long carts list only the first few lines so the link stays short. */
  maxListedItems?: number;
}

/**
 * Order message: the order link comes first, then the order number, item codes
 * and quantities, the total, and a plain request to confirm availability.
 */
export function buildOrderWhatsappMessage({
  orderUrl,
  orderNumber,
  lines,
  totalPaise,
  maxListedItems = 5,
}: OrderWhatsappMessageInput): string {
  const listed = lines.slice(0, Math.max(1, maxListedItems));
  const remaining = lines.length - listed.length;
  const itemLines = listed.map(
    (line, index) => `${index + 1}. ${line.code} x${line.quantity}`,
  );
  if (remaining > 0) itemLines.push(`+${remaining} more`);

  return [
    `Order: ${orderUrl}`,
    `Order no. ${orderNumber}`,
    ...itemLines,
    `Total: ${formatPaise(totalPaise)}`,
    'Please confirm availability.',
  ].join('\n');
}
