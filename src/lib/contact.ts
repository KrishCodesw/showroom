/** Contact-field normalisation and validation shared by checkout and API. */

export const ORDER_NAME_MAX = 80;
export const ORDER_NOTE_MAX = 500;
export const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/;

export function hasLetter(value: string): boolean {
  return /\p{L}/u.test(value);
}

/** Indian mobile numbers: 10 digits starting 6-9. Accepts +91 / 0 prefixes and spaces. */
export function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits;
}

export function isIndianMobile(raw: string): boolean {
  return /^[6-9]\d{9}$/.test(normalizePhone(raw));
}

export function normalizeName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

export function normalizeGstin(raw: string): string {
  return raw.replace(/\s+/g, '').toUpperCase();
}

export function normalizePin(raw: string): string {
  return raw.replace(/\D/g, '');
}

export function isIndianPin(raw: string): boolean {
  return /^[1-9]\d{5}$/.test(normalizePin(raw));
}

export function isGstin(raw: string): boolean {
  return GSTIN_PATTERN.test(normalizeGstin(raw));
}

export type CustomerField = 'name' | 'phone' | 'pin' | 'note' | 'gstin';

export interface CustomerDraft {
  name: string;
  phone: string;
  pin: string;
  note: string;
  gstin: string;
}

export interface NormalizedCustomer {
  name: string;
  phone: string;
  pin: string;
  note?: string;
  gstin?: string;
}

export type CustomerValidation =
  | { ok: true; value: NormalizedCustomer; errors: Partial<Record<CustomerField, string>> }
  | { ok: false; errors: Partial<Record<CustomerField, string>> };

export function validateCustomer(draft: CustomerDraft): CustomerValidation {
  const errors: Partial<Record<CustomerField, string>> = {};
  const name = normalizeName(draft.name);
  if (name.length < 2 || !hasLetter(name)) errors.name = 'Enter your name.';
  else if (name.length > ORDER_NAME_MAX) errors.name = 'Name is too long.';

  const phone = normalizePhone(draft.phone);
  if (!/^[6-9]\d{9}$/.test(phone)) errors.phone = 'Enter a 10-digit mobile number.';

  const pin = normalizePin(draft.pin);
  if (!/^[1-9]\d{5}$/.test(pin)) errors.pin = 'Enter a 6-digit PIN code.';

  const note = draft.note.trim();
  if (note.length > ORDER_NOTE_MAX) errors.note = `Keep the note under ${ORDER_NOTE_MAX} characters.`;

  const gstin = normalizeGstin(draft.gstin);
  if (gstin !== '' && !GSTIN_PATTERN.test(gstin)) {
    errors.gstin = 'Enter a 15-character GSTIN or leave it blank.';
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const value: NormalizedCustomer = { name, phone, pin };
  if (note !== '') value.note = note;
  if (gstin !== '') value.gstin = gstin;
  return { ok: true, value, errors };
}
