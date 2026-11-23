import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const BASE = process.env.BASE;

// Reads or changes the test database directly, the way the organizer could in the Cloudflare dashboard.
function sql(command) {
    const r = spawnSync('npx', ['wrangler', 'd1', 'execute', 'DB', '--local', '--persist-to', process.env.STATE, '--json', '--command', command], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`${r.stdout}${r.stderr}`);
    return JSON.parse(r.stdout).flatMap(x => x.results);
}

async function call(cookie, method, path, body, extra = {}) {
    const headers = { ...(cookie ? { cookie } : {}), ...extra };
    if (body !== undefined) headers['content-type'] ??= 'application/json';
    const res = await fetch(BASE + path, { method, headers, redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await res.json().catch(() => null);
    const set = res.headers.get('set-cookie');
    return { status: res.status, data, res, cookie: set ? set.split(';')[0] : null, setCookie: set };
}
async function login(username, password) {
    const r = await call(null, 'POST', '/api/login', { username, password });
    assert.equal(r.status, 200, `login ${username}: ${JSON.stringify(r.data)}`);
    return r.cookie;
}

const ORG_FIRST = 'first-time-secret';
const ORG_PW = 'organizer-own-pass';
const PARTNERS = ['alice', 'bob', 'carol', 'dave'];
const pw = {}; // username -> chosen password
const jar = {}; // username -> cookie
let admin;

test('nothing private is reachable without logging in', async () => {
    assert.equal((await call(null, 'GET', '/api/state')).status, 401);
    assert.equal((await call(null, 'GET', '/api/admin/users')).status, 401);
    for (const p of ['/', '/index.html', '/countdown.js', '/secret-santa/app.js', '/secret-santa/index.html']) {
        const r = await call(null, 'GET', p);
        assert.equal(r.status, 302, p);
        assert.equal(r.res.headers.get('location'), '/login');
    }
    // Pages remember where you were headed, so signing in takes you back there.
    for (const p of ['/secret-santa/', '/secret-santa', '/12-days/', '/brewonce/', '/announcements/', '/gallery/', '/games/']) {
        const r = await call(null, 'GET', p);
        assert.equal(r.status, 302, p);
        assert.equal(r.res.headers.get('location'), `/login?next=${encodeURIComponent(p)}`);
    }
    assert.equal((await fetch(BASE + '/login')).status, 200);
    assert.equal((await fetch(BASE + '/style.css')).status, 200);
});

test('a forged or garbage session cookie is refused', async () => {
    assert.equal((await call('session=not-a-real-token', 'GET', '/api/state')).status, 401);
});

test('wrong logins fail with one generic message', async () => {
    const wrongUser = await call(null, 'POST', '/api/login', { username: 'nobody', password: 'whatever123' });
    const wrongPw = await call(null, 'POST', '/api/login', { username: 'organizer', password: 'wrong-password' });
    assert.equal(wrongUser.status, 401);
    assert.equal(wrongPw.status, 401);
    assert.equal(wrongUser.data.error, wrongPw.data.error, 'does not reveal which usernames exist');
    assert.equal(wrongPw.setCookie, null);
});

test('the organizer account is created from the deployment secrets, then must pick a new password', async () => {
    const first = await call(null, 'POST', '/api/login', { username: 'ORGANIZER', password: ORG_FIRST }); // usernames are not case-sensitive
    assert.equal(first.status, 200);
    assert.equal(first.data.mustChange, true, 'the login page is told to go to the password step');
    const cookie = first.cookie;
    const s = (await call(cookie, 'GET', '/api/state')).data;
    assert.equal(s.user.mustChange, true);
    assert.equal(s.items, undefined, 'nothing else is returned until the password is changed');
    assert.equal((await call(cookie, 'GET', '/api/admin/users')).status, 403);
    assert.equal((await call(cookie, 'POST', '/api/items', { name: 'x' })).status, 403);

    assert.equal((await call(cookie, 'POST', '/api/password', { current: 'nope-nope-nope', new: ORG_PW })).status, 403);
    assert.equal((await call(cookie, 'POST', '/api/password', { current: ORG_FIRST, new: 'short' })).status, 400);
    const ok = await call(cookie, 'POST', '/api/password', { current: ORG_FIRST, new: ORG_PW });
    assert.equal(ok.status, 200);
    assert.equal((await call(cookie, 'GET', '/api/state')).status, 401, 'the old session is signed out');
    admin = ok.cookie;
    assert.equal((await call(admin, 'GET', '/api/state')).data.user.isAdmin, true);

    assert.equal((await call(null, 'POST', '/api/login', { username: 'organizer', password: ORG_FIRST })).status, 401, 'the secret no longer works');
});

test('signed in, every section of the site loads', async () => {
    const pages = {
        '/': 'Holiday Headquarters', '/secret-santa/': 'Secret Santa', '/12-days/': '12 Days of Christmas',
        '/brewonce/': 'Brewoncé', '/announcements/': 'Announcements', '/gallery/': 'Gallery', '/games/': 'Games'
    };
    for (const [p, title] of Object.entries(pages)) {
        const res = await fetch(BASE + p, { headers: { cookie: admin }, redirect: 'manual' });
        assert.equal(res.status, 200, p);
        const html = await res.text();
        assert.match(html, new RegExp(`<title>[^<]*${title}`), p);
        // One theme for the whole site: every page uses the same stylesheet and nothing else.
        assert.deepEqual([...html.matchAll(/rel="stylesheet" href="([^"]+)"/g)].map(m => m[1]).filter(h => !h.startsWith('https://fonts.')), ['/style.css'], p);
    }
    // Without the trailing slash you are sent to the folder, so the page's own files still load.
    const bare = await fetch(BASE + '/secret-santa', { headers: { cookie: admin }, redirect: 'manual' });
    assert.ok([301, 302, 307, 308].includes(bare.status), `status ${bare.status}`);
    assert.equal(new URL(bare.headers.get('location'), BASE).pathname, '/secret-santa/');
});

test('the policies are public, linked from every page, and nothing else comes with them', async () => {
    const policies = {
        '/legal/': 'Policies', '/legal/privacy': 'Privacy Policy', '/legal/terms': 'Terms of Service',
        '/legal/cookies': 'Cookie Policy', '/legal/retention': 'Data Retention Policy', '/legal/deletion': 'Data Deletion Policy'
    };
    const linked = new Set();
    for (const [p, title] of Object.entries(policies)) {
        const res = await fetch(BASE + p, { redirect: 'manual' }); // signed out
        assert.equal(res.status, 200, p);
        assert.equal(res.headers.get('set-cookie'), null, `${p} sets no cookie`);
        const html = await res.text();
        assert.match(html, new RegExp(`<title>${title} · Holiday Headquarters</title>`), p);
        for (const m of html.matchAll(/href="(\/legal\/[^"#]*)/g)) linked.add(m[1]);
    }
    for (const l of linked) assert.ok(l in policies, `${l} is a real policy page`);

    // Other spellings of a policy address go to the policy, not to the login page.
    for (const [from, to] of [['/legal', '/legal/'], ['/legal/privacy.html', '/legal/privacy'], ['/legal/terms/', '/legal/terms']]) {
        const r = await fetch(BASE + from, { redirect: 'manual' });
        assert.ok([301, 302, 307, 308].includes(r.status), `${from} -> ${r.status}`);
        assert.equal(new URL(r.headers.get('location'), BASE).pathname, to, from);
    }
    // Only the policies themselves are public: anything else under /legal/ still needs a sign-in.
    for (const p of ['/legal/nope', '/legal/privacy.txt', '/legal/%2F..%2Fsecret-santa%2Fapp.js', '/legal/..%2Fsecret-santa%2Fapp.js']) {
        const r = await fetch(BASE + p, { redirect: 'manual' });
        assert.equal(r.status, 302, p);
        assert.match(r.headers.get('location'), /^\/login/, p);
    }

    const login = await (await fetch(BASE + '/login')).text();
    assert.match(login, /By signing in, you confirm you're 16 or older/);
    for (const p of ['/', '/secret-santa/', '/12-days/', '/brewonce/', '/announcements/', '/gallery/', '/games/']) {
        const html = await (await fetch(BASE + p, { headers: { cookie: admin } })).text();
        for (const l of ['/legal/privacy', '/legal/terms', '/legal/cookies', '/legal/retention', '/legal/deletion']) {
            assert.ok(html.includes(`href="${l}"`), `${p} links to ${l}`);
        }
    }
});

test('the session cookie is HttpOnly and SameSite=Strict', async () => {
    const r = await call(null, 'POST', '/api/login', { username: 'organizer', password: ORG_PW });
    assert.equal(r.data.mustChange, false);
    assert.match(r.setCookie, /HttpOnly/);
    assert.match(r.setCookie, /SameSite=Strict/);
});

test('only the organizer can manage partners', async () => {
    for (const name of PARTNERS) {
        const r = await call(admin, 'POST', '/api/admin/users', { name: name[0].toUpperCase() + name.slice(1), username: name });
        assert.equal(r.status, 201);
        assert.match(r.data.password, /^[a-z2-9]{10}$/);
        pw[name] = r.data.password;
    }
    assert.equal((await call(admin, 'POST', '/api/admin/users', { name: 'Alice 2', username: 'ALICE' })).status, 409);
    assert.equal((await call(admin, 'POST', '/api/admin/users', { name: 'Bad', username: 'a b' })).status, 400);

    // Each partner must replace the temporary password first.
    for (const name of PARTNERS) {
        const c = await login(name, pw[name]);
        assert.equal((await call(c, 'GET', '/api/state')).data.user.mustChange, true);
        const next = `${name}-private-pass`;
        const ch = await call(c, 'POST', '/api/password', { current: pw[name], new: next });
        assert.equal(ch.status, 200);
        pw[name] = next;
        jar[name] = ch.cookie;
    }
    for (const [m, p, b] of [['GET', '/api/admin/users'], ['POST', '/api/admin/users', { name: 'X', username: 'xxx' }], ['POST', '/api/admin/draw', {}], ['DELETE', '/api/admin/draw'], ['DELETE', '/api/admin/users/1'], ['POST', '/api/admin/users/1/password']]) {
        assert.equal((await call(jar.alice, m, p, b)).status, 403, `${m} ${p}`);
    }
    const list = (await call(admin, 'GET', '/api/admin/users')).data;
    assert.equal(list.users.length, 5);
    assert.ok(!JSON.stringify(list).includes('pbkdf2'), 'password hashes never leave the server');
});

test('partners edit only their own wishlist', async () => {
    const add = await call(jar.alice, 'POST', '/api/items', { name: 'Espresso tamper', link: 'https://example.com/tamper', note: '58mm', price: '$30' });
    assert.equal(add.status, 201);
    const id = add.data.id;
    const bob = await call(jar.bob, 'POST', '/api/items', { name: 'Oat milk frother' });
    assert.equal(bob.status, 201);

    // Someone else's item looks exactly like a missing one, for every write.
    for (const [m, b] of [['PATCH', { name: 'Hacked' }], ['DELETE']]) {
        assert.equal((await call(jar.bob, m, `/api/items/${id}`, b)).status, 404, m);
    }
    assert.equal((await call(admin, 'DELETE', `/api/items/${id}`)).status, 404, 'not even the organizer');
    assert.equal((await call(jar.alice, 'GET', '/api/state')).data.items[0].name, 'Espresso tamper');

    assert.equal((await call(jar.alice, 'PATCH', `/api/items/${id}`, { name: 'Espresso tamper', price: '$35', link: '' })).status, 200);
    assert.equal((await call(jar.alice, 'GET', '/api/state')).data.items[0].price, '$35');
    assert.equal((await call(jar.alice, 'POST', '/api/items', { name: '' })).status, 400);
    assert.equal((await call(jar.alice, 'POST', '/api/items', { name: 'x', link: 'javascript:alert(1)' })).status, 400);
    assert.equal((await call(jar.alice, 'POST', '/api/items', { name: 'x', link: 'ftp://example.com' })).status, 400);
});

test('cross-site writes are refused', async () => {
    const r = await call(jar.alice, 'POST', '/api/items', { name: 'sneaky' }, { origin: 'https://evil.example' });
    assert.equal(r.status, 403);
});

test('no draw yet: nobody has a match', async () => {
    const s = (await call(jar.alice, 'GET', '/api/state')).data;
    assert.deepEqual(s.draw, { done: false, recipient: null });
});

test('only the organizer can run the draw', async () => {
    assert.equal((await call(jar.alice, 'POST', '/api/admin/draw', {})).status, 403);
});

test('the draw gives everyone exactly one other person, and nobody is left out', async () => {
    assert.equal((await call(admin, 'POST', '/api/admin/draw', {})).status, 200);
    const everyone = ['organizer', ...PARTNERS];
    jar.organizer = admin;
    const names = { organizer: 'organizer', alice: 'Alice', bob: 'Bob', carol: 'Carol', dave: 'Dave' };

    const matches = {};
    for (const u of everyone) {
        const s = (await call(jar[u], 'GET', '/api/state')).data;
        assert.equal(s.draw.done, true);
        assert.ok(s.draw.recipient, `${u} has a match`);
        assert.notEqual(s.draw.recipient.name, names[u], `${u} did not draw themselves`);
        matches[u] = s.draw.recipient.name;
    }
    assert.deepEqual(Object.values(matches).sort(), Object.values(names).sort(), 'every person is drawn exactly once');
});

test('you see your match\'s wishlist, read-only, and nothing else', async () => {
    // Find who drew Alice's list.
    let santa;
    for (const u of ['organizer', ...PARTNERS]) {
        if ((await call(jar[u], 'GET', '/api/state')).data.draw.recipient.name === 'Alice') santa = u;
    }
    const s = (await call(jar[santa], 'GET', '/api/state')).data;
    assert.equal(s.draw.recipient.items[0].name, 'Espresso tamper');
    assert.equal(s.draw.recipient.items[0].price, '$35', 'sees the latest version of their list');
    // The match's list is never editable through the API.
    const aliceItem = s.draw.recipient.items[0].id;
    assert.equal((await call(jar[santa], 'PATCH', `/api/items/${aliceItem}`, { name: 'Hacked' })).status, 404);
    assert.equal((await call(jar[santa], 'DELETE', `/api/items/${aliceItem}`)).status, 404);
});

test('nobody learns who drew them, and the organizer sees no matches either', async () => {
    const aliceState = JSON.stringify((await call(jar.alice, 'GET', '/api/state')).data);
    // Alice's own response names only her match, never her Santa; check by looking for every other name.
    const match = (await call(jar.alice, 'GET', '/api/state')).data.draw.recipient.name;
    for (const n of ['Bob', 'Carol', 'Dave', 'organizer']) {
        if (n !== match) assert.ok(!aliceState.includes(n), `Alice's data does not mention ${n}`);
    }
    const adminView = JSON.stringify((await call(admin, 'GET', '/api/admin/users')).data);
    assert.ok(!/recipient|receiver|giver|assign|santa/i.test(adminView), 'organizer view has no match data');
    // There is simply no endpoint that lists matches.
    for (const p of ['/api/draw', '/api/admin/draw', '/api/assignments', '/api/admin/assignments', '/api/users', '/api/people']) {
        const r = await call(admin, 'GET', p);
        assert.ok([404, 405].includes(r.status), `${p} -> ${r.status}`);
    }
});

test('the draw cannot be silently redone, and redrawing keeps everything valid and random', async () => {
    assert.equal((await call(admin, 'POST', '/api/admin/draw', {})).status, 409);
    const seen = new Set();
    for (let i = 0; i < 8; i++) {
        assert.equal((await call(admin, 'POST', '/api/admin/draw', { redo: true })).status, 200);
        const m = {};
        for (const u of ['organizer', ...PARTNERS]) m[u] = (await call(jar[u], 'GET', '/api/state')).data.draw.recipient.name;
        assert.equal(new Set(Object.values(m)).size, 5);
        seen.add(JSON.stringify(m));
    }
    assert.ok(seen.size > 1, 'results vary between draws');
});

test('removing a partner after the draw cancels it, but only when confirmed', async () => {
    const dave = (await call(admin, 'GET', '/api/admin/users')).data.users.find(u => u.username === 'dave');
    assert.equal((await call(null, 'POST', '/api/login', { username: 'dave', password: 'a-wrong-guess' })).status, 401);
    assert.equal(sql("SELECT key FROM login_failures WHERE key = 'user:dave'").length, 1);
    assert.equal((await call(admin, 'DELETE', `/api/admin/users/${dave.id}`)).status, 409);
    assert.equal((await call(admin, 'DELETE', `/api/admin/users/${dave.id}?resetDraw=1`)).status, 200);
    assert.equal((await call(jar.dave, 'GET', '/api/state')).status, 401, 'their session ends');
    assert.deepEqual(sql("SELECT key FROM login_failures WHERE key = 'user:dave'"), [], 'their failed sign-in records go too');
    assert.deepEqual(sql("SELECT id FROM items WHERE user_id = " + dave.id), [], 'and their wishlist');
    assert.deepEqual((await call(jar.alice, 'GET', '/api/state')).data.draw, { done: false, recipient: null });
    const self = (await call(admin, 'GET', '/api/admin/users')).data.users.find(u => u.username === 'organizer');
    assert.equal((await call(admin, 'DELETE', `/api/admin/users/${self.id}`)).status, 400, 'the organizer cannot remove themselves');
});

test('a new partner added after the draw is flagged as having no match', async () => {
    assert.equal((await call(admin, 'POST', '/api/admin/draw', {})).status, 200);
    const late = await call(admin, 'POST', '/api/admin/users', { name: 'Eve', username: 'eve' });
    const c = await login('eve', late.data.password);
    await call(c, 'POST', '/api/password', { current: late.data.password, new: 'eve-private-pass' });
    const list = (await call(admin, 'GET', '/api/admin/users')).data;
    assert.equal(list.users.find(u => u.username === 'eve').inDraw, false);
    assert.equal(list.users.find(u => u.username === 'alice').inDraw, true);
    await call(admin, 'DELETE', '/api/admin/draw');
});

test('drawing needs at least 3 people', async () => {
    // Remove people until only the organizer and one partner remain.
    const users = (await call(admin, 'GET', '/api/admin/users')).data.users.filter(u => !u.isAdmin);
    for (const u of users.slice(1)) await call(admin, 'DELETE', `/api/admin/users/${u.id}`);
    assert.equal((await call(admin, 'POST', '/api/admin/draw', {})).status, 400);
});

test('resetting a password signs that person out and forces a new one', async () => {
    const u = (await call(admin, 'GET', '/api/admin/users')).data.users.find(x => !x.isAdmin);
    const before = await login(u.username, pw[u.username] || 'x').catch(() => null);
    const r = await call(admin, 'POST', `/api/admin/users/${u.id}/password`);
    assert.equal(r.status, 200);
    if (before) assert.equal((await call(before, 'GET', '/api/state')).status, 401);
    assert.equal((await call(null, 'POST', '/api/login', { username: u.username, password: pw[u.username] || 'x' })).status, 401, 'old password dead');
    const c = await login(u.username, r.data.password);
    assert.equal((await call(c, 'GET', '/api/state')).data.user.mustChange, true);
    assert.equal((await call(admin, 'POST', `/api/admin/users/${(await call(admin, 'GET', '/api/admin/users')).data.users.find(x => x.isAdmin).id}/password`)).status, 400, 'organizer resets their own via Change password');
});

test('logging out ends the session', async () => {
    const c = await login('organizer', ORG_PW);
    assert.equal((await call(c, 'POST', '/api/logout')).status, 200);
    assert.equal((await call(c, 'GET', '/api/state')).status, 401);
});

test('repeated wrong passwords lock the account for a while, even for the right password', async () => {
    for (let i = 0; i < 5; i++) {
        assert.equal((await call(null, 'POST', '/api/login', { username: 'organizer', password: `wrong-guess-${i}` })).status, 401);
    }
    assert.equal((await call(null, 'POST', '/api/login', { username: 'organizer', password: ORG_PW })).status, 429);
});

test('the daily cleanup deletes expired sign-ins and old failed-login records, and nothing current', async () => {
    const hourAgo = Math.floor(Date.now() / 1000) - 3600;
    sql(`INSERT INTO sessions (token_hash, user_id, expires_at) SELECT 'expired-test', id, ${hourAgo} FROM users WHERE is_admin = 1;
         INSERT INTO login_failures (key, count, first_at) VALUES ('ip:203.0.113.9', 3, ${hourAgo}), ('user:typo-name', 1, ${hourAgo});`);

    const res = await fetch(BASE + '/__scheduled?cron=17+9+*+*+*');
    assert.equal(res.status, 200, await res.text());

    assert.deepEqual(sql("SELECT token_hash FROM sessions WHERE token_hash = 'expired-test'"), []);
    assert.deepEqual(sql("SELECT key FROM login_failures WHERE key IN ('ip:203.0.113.9', 'user:typo-name')"), []);
    // Current data stays: the lock from the test above still holds, and live sessions still work.
    assert.equal((await call(null, 'POST', '/api/login', { username: 'organizer', password: ORG_PW })).status, 429);
    assert.equal((await call(admin, 'GET', '/api/state')).status, 200);
});
