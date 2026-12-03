// Push notifications: saving and removing a device, then the daily job's price-alert and streak pushes
// (the fake backend records pushes instead of sending them; an endpoint with "gone" acts unsubscribed)
const B = process.env.TEST_BASE || 'http://localhost:5053';
let pass = 0, failN = 0;
const ok = (c, label, x) => { if (c) pass++; else { failN++; console.log('FAIL', label, x !== undefined ? JSON.stringify(x).slice(0, 400) : ''); } };
const json = (path, body, tok) => fetch(B + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(body) });
const dump = async () => (await fetch(B + '/__db')).json();
const signup = async (email, name) => (await (await json('/api/auth', { action: 'signup', name, email, password: 'secret99' })).json()).token;
const sub = (id, host = 'fcm.googleapis.com') => ({ endpoint: `https://${host}/fcm/send/${id}`, keys: { p256dh: 'B' + 'x'.repeat(86), auth: 'a'.repeat(22) } });

const pia = await signup('pia@test.dev', 'Pia'), quin = await signup('quin@test.dev', 'Quin'), rae = await signup('rae@test.dev', 'Rae');

// Saving devices
ok((await json('/api/user', { push: sub('x1') })).status === 401, 'no sign-in, no device');
for (const bad of [{ endpoint: 'http://fcm.googleapis.com/x', keys: sub('y').keys }, { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'short', auth: 'a'.repeat(22) } }, { endpoint: 'javascript:alert(1)', keys: sub('y').keys }, null, 'nope']) {
  const r = await json('/api/user', { push: bad === null ? undefined : bad }, pia);
  ok(r.status === 400 || (bad === null && r.status === 200), 'bad subscriptions are refused', { bad, status: r.status });
}
ok((await json('/api/user', { push: sub('pia-phone') }, pia)).status === 200, 'a phone subscribes');
ok((await json('/api/user', { push: sub('pia-laptop', 'updates.push.services.mozilla.com') }, pia)).status === 200, 'a second device subscribes');
ok((await json('/api/user', { push: sub('pia-phone') }, pia)).status === 200, 'subscribing again is fine');
ok((await json('/api/user', { push: sub('quin-gone') }, quin)).status === 200, 'a device that will turn out to be gone');
ok((await json('/api/user', { push: sub('rae-phone') }, rae)).status === 200, 'Rae subscribes');
let d = await dump();
ok(d.tables.push_subs.length === 4 && d.tables.push_subs.filter(s => s.email === 'pia@test.dev').length === 2, 'one row per device, kept with its account', d.tables.push_subs.map(s => s.email));

// Someone can't remove another person's device
await json('/api/user', { push: null, endpoint: sub('rae-phone').endpoint }, pia);
ok((await dump()).tables.push_subs.some(s => s.endpoint.endsWith('rae-phone')), "removing only works on your own devices");

// Price alerts: Pia's crosses; Quin's too but Quin's only device is gone. Emails off doesn't stop the push.
await json('/api/user', { patch: { alerts: [{ ticker: 'AAPL', targetPrice: 1, direction: 'above', fired: false }], alert_emails: false } }, pia);
await json('/api/user', { patch: { alerts: [{ ticker: 'MSFT', targetPrice: 1, direction: 'above', fired: false }] } }, quin);
// Streaks: Rae's 5-day streak is still waiting for today (New York time); Quin already did today's
const ny = t => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
await json('/api/user', { patch: { learn: { xp: 50, dstreak: 5, dlast: ny(Date.now() - 864e5) } } }, rae);
await json('/api/user', { patch: { learn: { xp: 50, dstreak: 9, dlast: ny(Date.now()) } } }, quin);

const r = await (await fetch(B + '/api/send-digest?job=alerts')).json();
ok(r.ok && r.alerts.fired === 2, 'both alerts fired', r.alerts);
ok(r.alerts.pushed?.sent === 2 && r.alerts.pushed?.gone === 1, "alert pushes: Pia's two devices, Quin's gone device noticed", r.alerts.pushed);
ok(r.streaks?.reminded === 1 && r.streaks?.pushed?.sent === 1, 'one streak reminder (Rae)', r.streaks);
d = await dump();
const toPia = d.pushes.filter(p => /pia-/.test(p.endpoint)), toRae = d.pushes.filter(p => /rae-/.test(p.endpoint));
ok(toPia.length === 2 && toPia.every(p => /AAPL hit your \$1\.00 alert/.test(p.payload.title) && p.payload.url === '/stock/AAPL'), 'Pia gets the alert on both devices, linking to the stock', toPia.map(p => p.payload));
ok(toRae.length === 1 && /5-day streak ends tonight/.test(toRae[0].payload.title) && toRae[0].payload.url === '/learn', 'Rae gets the streak reminder, linking to Learn', toRae.map(p => p.payload));
ok(!d.pushes.some(p => /quin/.test(p.endpoint)), 'nothing reaches a gone device');
ok(!d.tables.push_subs.some(s => s.endpoint.endsWith('quin-gone')), 'a gone device is forgotten');
ok(!d.mail.some(m => (Array.isArray(m.to) ? m.to : [m.to]).includes('pia@test.dev')), "Pia's alert email stays off");

// Turning it off on one device
ok((await json('/api/user', { push: null, endpoint: sub('pia-phone').endpoint }, pia)).status === 200, 'a device unsubscribes');
d = await dump();
ok(!d.tables.push_subs.some(s => s.endpoint.endsWith('pia-phone')) && d.tables.push_subs.some(s => s.endpoint.endsWith('pia-laptop')), 'only that device is removed');

// The service worker shows pushes and opens their page
const sw = await (await fetch(B + '/sw.js')).text();
ok(/addEventListener\('push'/.test(sw) && /showNotification/.test(sw) && /addEventListener\('notificationclick'/.test(sw), 'service worker handles push and taps');

console.log(`\n${pass} passed, ${failN} failed`);
process.exit(failN ? 1 : 0);
