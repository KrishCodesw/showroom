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
