// Input checks for the API. Every message here is safe to show to players.
export class InputError extends Error { constructor(message, field) { super(message); this.status = 400; this.userFacing = true; this.field = field; } }
const bad = (msg, field) => { throw new InputError(msg, field); };

// Ugandan mobile numbers: 07XX XXX XXX, 7XX XXX XXX, +256 7XX XXX XXX or 256 7XX XXX XXX.
export function normalisePhone(input) {
  if (typeof input !== 'string') bad('Enter your phone number', 'phone');
  const digits = input.replace(/[\s\-().]/g, '');
  let m;
  if ((m = /^(?:\+?256|0)?(7\d{8})$/.exec(digits))) return '+256' + m[1];
  bad('Enter a Ugandan mobile number like 0772 123 456', 'phone');
}

export function fullName(v) {
  const s = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
  if (s.length < 2 || s.length > 60) bad('Enter your full name (2 to 60 characters)', 'full_name');
  if (!/^[\p{L}][\p{L}\p{M} .'-]*$/u.test(s)) bad('Use letters, spaces, apostrophes or hyphens in your name', 'full_name');
  if (s.split(' ').length < 2) bad('Enter your first and last name', 'full_name');
  return s;
}

export function dateOfBirth(v, minAge = 18, today = new Date()) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) bad('Enter your date of birth', 'date_of_birth');
  const d = new Date(v + 'T00:00:00Z');
  if (isNaN(d) || d.toISOString().slice(0, 10) !== v || d.getUTCFullYear() < 1900) bad('Enter a valid date of birth', 'date_of_birth');
  const kampala = new Date(today.getTime() + 3 * 3600e3);
  const limit = Date.UTC(kampala.getUTCFullYear() - minAge, kampala.getUTCMonth(), kampala.getUTCDate());
  if (d.getTime() > limit) bad(`You must be ${minAge} or older to open an account`, 'date_of_birth');
  return v;
}

const COMMON = new Set(['password', 'password1', '12345678', '123456789', '1234567890', 'qwerty123', '11111111', '00000000', 'iloveyou', 'tatu1234']);
export function password(v, phone) {
  if (typeof v !== 'string' || v.length < 8) bad('Use at least 8 characters for your password', 'password');
  if (v.length > 72) bad('Use at most 72 characters for your password', 'password');
  if (COMMON.has(v.toLowerCase()) || /^(\d)\1+$/.test(v)) bad('That password is too easy to guess', 'password');
  if (phone && v.replace(/\D/g, '').length >= 9 && phone.endsWith(v.replace(/\D/g, '').slice(-9))) bad("Don't use your phone number as your password", 'password');
  if (!/[A-Za-z]/.test(v) || !/\d/.test(v)) bad('Use both letters and numbers in your password', 'password');
  return v;
}

export function optionalText(v, max, field) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.trim().length > max) bad(`Keep ${field} under ${max} characters`, field);
  return v.trim() || null;
}

export function optionalEmail(v) {
  const s = optionalText(v, 120, 'email');
  if (s && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)) bad('Enter a valid email address or leave it blank', 'email');
  return s;
}

export function uuid(v, field = 'id') {
  if (typeof v !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) bad('Not found', field);
  return v.toLowerCase();
}

export function int(v, field, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
  if (!Number.isSafeInteger(n) || n < min || n > max) bad(`Enter a whole number for ${field}`, field);
  return n;
}

export function picks(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) bad('Picks are missing', 'picks');
  const out = {};
  for (const [k, p] of Object.entries(v)) {
    if (!/^\d{1,18}$/.test(k) || !['H', 'D', 'A'].includes(p)) bad('Each pick must be H, D or A', 'picks');
    out[k] = p;
  }
  if (Object.keys(out).length > 200) bad('Too many picks', 'picks');
  return out;
}
