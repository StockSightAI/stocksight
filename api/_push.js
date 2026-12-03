// Push notifications (Web Push). A browser that says yes hands us a subscription: an address at its push
// service plus two keys. We keep it in push_subs (server only) and send short notifications to it:
// price alerts, streak reminders and league results (see _daily.js and _leagues.js).
//
// Env vars: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY (one pair; the public one is also in app.js as PUSH_KEY).
// Optional: VAPID_SUBJECT, a mailto: link push services can use to reach us (default stocksightai@gmail.com).
// Tests set PUSH_FAKE=1: nothing leaves the machine; each send is a fetch to https://push.fake/send instead.
//
// Table (Supabase SQL editor):
//   create table if not exists push_subs (
//     endpoint text primary key, email text not null, p256dh text not null, auth text not null,
//     created_at timestamptz not null default now());
//   create index if not exists push_subs_email on push_subs (email);
//   alter table push_subs enable row level security;
//   revoke all on push_subs from anon, authenticated;
import webpush from 'web-push';
import { db } from './_auth.js';

const list = r => (Array.isArray(r) ? r : []);
const enc = encodeURIComponent;
const inList = vals => enc(`in.(${vals.map(v => `"${String(v).replace(/["\\]/g, '')}"`).join(',')})`);
export const pushReady = () => process.env.PUSH_FAKE === '1' || !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);

// Only real push services: an https address and keys of the right shape
const B64URL = /^[A-Za-z0-9_-]+$/;
export function cleanSub(s) {
  const endpoint = String(s?.endpoint || ''), p256dh = String(s?.keys?.p256dh || ''), auth = String(s?.keys?.auth || '');
  let host = '';
  try { const u = new URL(endpoint); if (u.protocol === 'https:') host = u.hostname; } catch {}
  if (!host || endpoint.length > 1000 || !B64URL.test(p256dh) || p256dh.length < 40 || p256dh.length > 200 || !B64URL.test(auth) || auth.length < 10 || auth.length > 60) return null;
  return { endpoint, p256dh, auth };
}

export async function saveSub(email, sub) {
  const s = cleanSub(sub);
  if (!s) return false;
  await db('push_subs?on_conflict=endpoint', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: { ...s, email } });
  return true;
}
export async function dropSub(email, endpoint) {
  await db(`push_subs?endpoint=eq.${enc(String(endpoint || ''))}&email=eq.${enc(email)}`, { method: 'DELETE' });
}

async function deliver(sub, payload) {
  if (process.env.PUSH_FAKE === '1') {
    const r = await fetch('https://push.fake/send', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint, payload }) });
    return r.status;
  }
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:stocksightai@gmail.com', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  const r = await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), { TTL: 6 * 3600, urgency: 'normal' });
  return r.statusCode;
}

// messages: { email: { title, body, url, tag } }. Each of a person's devices gets theirs.
// A device the push service says is gone (404 or 410) is forgotten.
export async function pushTo(messages) {
  const emails = Object.keys(messages);
  const out = { devices: 0, sent: 0, gone: 0, failed: 0 };
  if (!emails.length || !pushReady()) return out;
  let subs = [];
  for (let i = 0; i < emails.length; i += 100) {
    try { subs.push(...list(await db(`push_subs?email=${inList(emails.slice(i, i + 100))}&select=endpoint,email,p256dh,auth&limit=2000`))); }
    catch { return out; }   // before the push_subs table exists
  }
  out.devices = subs.length;
  for (const sub of subs) {
    const m = messages[sub.email];
    if (!m) continue;
    try {
      const status = await deliver(sub, { title: m.title, body: m.body, url: m.url || '/', tag: m.tag || 'stocksight' });
      if (status === 404 || status === 410) { out.gone++; await db(`push_subs?endpoint=eq.${enc(sub.endpoint)}`, { method: 'DELETE' }).catch(() => {}); }
      else if (status >= 200 && status < 300) out.sent++;
      else out.failed++;
    } catch (e) {
      if (e?.statusCode === 404 || e?.statusCode === 410) { out.gone++; await db(`push_subs?endpoint=eq.${enc(sub.endpoint)}`, { method: 'DELETE' }).catch(() => {}); }
      else out.failed++;
    }
  }
  return out;
}
