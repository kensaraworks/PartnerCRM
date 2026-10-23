// Writes public/config.js from environment variables (Vercel build step / local `npm run dev`).
// The anon/publishable key is safe in the browser: Row Level Security limits it to signed-in users.
const fs = require('fs');
const path = require('path');

const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY
  || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

if (!url || !key) {
  console.error('Missing SUPABASE_URL and SUPABASE_ANON_KEY (or SUPABASE_PUBLISHABLE_KEY).');
  if (process.env.VERCEL) console.error('Add them in Vercel: Project → Settings → Environment Variables, then redeploy.');
  process.exit(1);
}
const jwtRole = (() => {
  try { return JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()).role; } catch { return null; }
})();
if (key.startsWith('sb_secret_') || jwtRole === 'service_role') {
  console.error('Refusing to publish a service-role/secret key to the browser. Use the anon or publishable key.');
  process.exit(1);
}

const out = path.join(__dirname, '..', 'public', 'config.js');
// Public half of the Web Push key pair (meeting reminders); optional
const vapidPublicKey = process.env.VAPID_PUBLIC_KEY || '';
fs.writeFileSync(out, `window.CRM_CONFIG = ${JSON.stringify({ supabaseUrl: url, supabaseAnonKey: key, vapidPublicKey })};\n`);
console.log(`Wrote ${path.relative(process.cwd(), out)}`);
