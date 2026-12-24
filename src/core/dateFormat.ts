/** How new date fields write the date. */
export const DATE_FORMAT = 'dd/mm/yyyy';

const TOKEN = /yyyy|mm|dd|m|d/g;

/** Only numeric day, month and four-digit year. Anything else is edited as plain text. */
export function isPlainDateFormat(format: string): boolean {
  const parts = format.split(/[/.\- ]+/);
  return parts.length === 3 && parts.every((p) => /^(?:yyyy|mm?|dd?)$/.test(p)) && new Set(parts.map((p) => p[0])).size === 3;
}

/** "2026-12-25" as the PDF writes it. */
export function isoToPdfDate(iso: string, format: string): string {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  const part: Record<string, string> = { yyyy: y, mm: m, m: String(Number(m)), dd: d, d: String(Number(d)) };
  return format.replace(TOKEN, (t) => part[t]);
}

/** Back to "2026-12-25". Null when the text is not a real date in that format. */
export function pdfDateToIso(text: string, format: string): string | null {
  const order = format.match(TOKEN) ?? [];
  const re = format.replace(/[.\-/]/g, '\\$&').replace(TOKEN, (t) => (t === 'yyyy' ? '(\\d{4})' : '(\\d{1,2})'));
  const m = new RegExp(`^${re}$`).exec(text.trim());
  if (!m) return null;
  const get = (c: string) => m[1 + order.findIndex((t) => t[0] === c)].padStart(2, '0');
  const iso = `${get('y')}-${get('m')}-${get('d')}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso ? null : iso;
}
