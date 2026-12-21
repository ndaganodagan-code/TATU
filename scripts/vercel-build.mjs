// Vercel build: copies only the public site (pages, styles, scripts, images) into public/.
// Server code, database files, tests and docs stay out of the website.
// data/fixtures.json is left out on purpose: vercel.json sends that path to api/feed,
// which serves the live fixtures from Supabase.
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public');

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(ROOT)) if (f.endsWith('.html')) cpSync(join(ROOT, f), join(OUT, f));
for (const d of ['assets', 'css', 'js']) cpSync(join(ROOT, d), join(OUT, d), { recursive: true });
console.log('Built public/ with', readdirSync(OUT).length, 'entries');
