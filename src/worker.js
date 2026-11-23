/* Secret Santa API.

   Everything except the login page requires a valid session cookie.
   - Every partner edits only their own wishlist.
   - Every partner can see exactly one other list: the person they drew.
   - Nobody (the organizer included) can learn who drew whom through the API. */

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const json = (data, status = 200, headers = {}) =>
    new Response(JSON.stringify(data), {
        status,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }
    });

export default {
    async fetch(request, env) {
        try {
            return await handle(request, env);
        } catch (e) {
            if (e instanceof HttpError) return json({ error: e.message }, e.status);
            console.error(e);
            return json({ error: 'Something went wrong' }, 500);
        }
    },
    // Runs once a day (see "triggers" in wrangler.jsonc), so short-lived data is deleted on schedule
    // even when nobody signs in for a while. The Data Retention Policy (public/legal/retention.html) relies on this.
    async scheduled(controller, env) {
        await cleanup(env);
    }
};

/* ---------------- Passwords ---------------- */

const ITERATIONS = 100000; // the most Workers' WebCrypto allows for PBKDF2
const MAX_PASSWORD = 128;
const MIN_PASSWORD = 8;

const toB64 = bytes => btoa(String.fromCharCode(...bytes));
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const toB64Url = bytes => toB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function pbkdf2(password, salt, iterations) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}

async function hashPassword(password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    return `pbkdf2$${ITERATIONS}$${toB64(salt)}$${toB64(await pbkdf2(password, salt, ITERATIONS))}`;
}

function sameBytes(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
    return diff === 0;
}

async function checkPassword(password, stored) {
    const [scheme, iterations, salt, hash] = stored.split('$');
    if (scheme !== 'pbkdf2') return false;
    return sameBytes(await pbkdf2(password, fromB64(salt), +iterations), fromB64(hash));
}

// Used when a username does not exist, so a wrong username takes as long as a wrong password.
const DUMMY_HASH = `pbkdf2$${ITERATIONS}$AAAAAAAAAAAAAAAAAAAAAA==$${toB64(new Uint8Array(32))}`;

// Temporary passwords: easy to read out loud (no 0/O, 1/l/I), drawn without modulo bias.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
function tempPassword() {
    const limit = 256 - (256 % ALPHABET.length);
    let out = '';
    while (out.length < 10) {
        for (const b of crypto.getRandomValues(new Uint8Array(16))) {
            if (b < limit && out.length < 10) out += ALPHABET[b % ALPHABET.length];
        }
    }
    return out;
}

function validPassword(value, label = 'Password') {
    if (typeof value !== 'string') throw new HttpError(400, `${label} is required`);
    if (value.length < MIN_PASSWORD) throw new HttpError(400, `${label} must be at least ${MIN_PASSWORD} characters`);
    if (value.length > MAX_PASSWORD) throw new HttpError(400, `${label} is too long (max ${MAX_PASSWORD})`);
    return value;
}

/* ---------------- Sessions ---------------- */

const SESSION_SECONDS = 7 * 24 * 3600;
const COOKIE = 'session';
const now = () => Math.floor(Date.now() / 1000);

async function sha256(text) {
    return toB64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
}

function readCookie(request, name) {
    const m = (request.headers.get('cookie') || '').match(new RegExp(`(?:^|; )${name}=([^;]+)`));
    return m ? m[1] : null;
}

const cookieHeader = (url, value, maxAge) =>
    `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${url.protocol === 'https:' ? '; Secure' : ''}`;

async function startSession(env, url, userId) {
    const token = toB64Url(crypto.getRandomValues(new Uint8Array(32)));
    await env.DB.batch([
        env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now()),
        env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(await sha256(token), userId, now() + SESSION_SECONDS)
    ]);
    return cookieHeader(url, token, SESSION_SECONDS);
}

async function currentUser(request, env) {
    const token = readCookie(request, COOKIE);
    if (!token) return null;
    return env.DB.prepare(
        `SELECT u.id, u.username, u.name, u.is_admin AS isAdmin, u.must_change AS mustChange
           FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ? AND s.expires_at > ?`
    ).bind(await sha256(token), now()).first();
}

/* ---------------- Login throttling ---------------- */

const WINDOW = 15 * 60;
const USER_LIMIT = 5;
const IP_LIMIT = 30;

async function throttled(env, key, limit) {
    const row = await env.DB.prepare('SELECT count, first_at FROM login_failures WHERE key = ?').bind(key).first();
    return !!row && now() - row.first_at < WINDOW && row.count >= limit;
}

// Deletes expired sign-ins and failed-login records whose 15 minutes are up. Those records hold IP addresses
// and whatever was typed as a username (sometimes a password by mistake), so they should not linger.
const cleanup = env => env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now()),
    env.DB.prepare('DELETE FROM login_failures WHERE first_at <= ?').bind(now() - WINDOW)
]);

const recordFailure = (env, key) =>
    env.DB.prepare(
        `INSERT INTO login_failures (key, count, first_at) VALUES (?1, 1, ?2)
         ON CONFLICT(key) DO UPDATE SET
           count    = CASE WHEN ?2 - first_at >= ?3 THEN 1 ELSE count + 1 END,
           first_at = CASE WHEN ?2 - first_at >= ?3 THEN ?2 ELSE first_at END`
    ).bind(key, now(), WINDOW);

/* ---------------- Validation ---------------- */

function text(value, label, max, required = false) {
    if (value == null || value === '') {
        if (required) throw new HttpError(400, `${label} is required`);
        return '';
    }
    if (typeof value !== 'string') throw new HttpError(400, `${label} must be text`);
    const v = value.trim();
    if (required && !v) throw new HttpError(400, `${label} is required`);
    if (v.length > max) throw new HttpError(400, `${label} is too long (max ${max})`);
    return v;
}

function link(value) {
    const v = text(value, 'Link', 500);
    if (!v) return '';
    let u;
    try { u = new URL(v); } catch { throw new HttpError(400, 'Link must be a full web address'); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new HttpError(400, 'Link must start with http:// or https://');
    return u.href;
}

function username(value) {
    const v = text(value, 'Username', 30, true).toLowerCase();
    if (!/^[a-z0-9._-]{3,30}$/.test(v)) throw new HttpError(400, 'Username must be 3-30 letters, numbers, dots, dashes or underscores');
    return v;
}

async function readBody(request) {
    if (!(request.headers.get('content-type') || '').includes('application/json')) throw new HttpError(415, 'Expected JSON');
    let body;
    try { body = await request.json(); } catch { throw new HttpError(400, 'Invalid JSON'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Expected an object');
    return body;
}

/* ---------------- Routing ---------------- */

// Reachable without logging in. Nothing private lives in these files. The policies are public so anyone can
// read them before signing in. Each address is listed exactly (no prefix match), so nothing else slips through.
const POLICIES = ['privacy', 'terms', 'cookies', 'retention', 'deletion'];
const PUBLIC_PAGES = new Set([
    '/login', '/login.html', '/login.js', '/style.css',
    '/legal', '/legal/', '/legal/index.html',
    ...POLICIES.flatMap(p => [`/legal/${p}`, `/legal/${p}.html`, `/legal/${p}/`])
]);
const redirect = (to, headers = {}) => new Response(null, { status: 302, headers: { location: to, 'cache-control': 'no-store', ...headers } });

async function handle(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    if (!path.startsWith('/api/')) {
        if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
        if (PUBLIC_PAGES.has(path)) {
            // Someone already signed in has no use for the login page.
            if ((path === '/login' || path === '/login.html') && (await currentUser(request, env))) return redirect('/');
            return env.ASSETS.fetch(request);
        }
        if (!(await currentUser(request, env))) {
            // For a page (not a file like app.js), remember it so signing in comes back here.
            const isPage = path !== '/' && !/\.[a-z0-9]+$/i.test(path);
            return redirect(isPage ? `/login?next=${encodeURIComponent(path)}` : '/login');
        }
        return env.ASSETS.fetch(request);
    }

    if (method !== 'GET') {
        // Cookies are SameSite=Strict already; this is the second lock.
        const origin = request.headers.get('origin');
        if (origin && new URL(origin).host !== url.host) throw new HttpError(403, 'Cross-site request refused');
    }

    if (path === '/api/login' && method === 'POST') return login(request, env, url);

    const me = await currentUser(request, env);
    if (!me) throw new HttpError(401, 'Sign in required');

    if (path === '/api/logout' && method === 'POST') return logout(request, env, url);
    if (path === '/api/state' && method === 'GET') return state(env, me);
    if (path === '/api/password' && method === 'POST') return changePassword(request, env, url, me);

    // A temporary password must be replaced before anything else works.
    if (me.mustChange) throw new HttpError(403, 'Choose a new password first');

    let r;
    if (path === '/api/items' && method === 'POST') return addItem(request, env, me);
    if ((r = path.match(/^\/api\/items\/(\d+)$/))) {
        if (method === 'PATCH') return updateItem(request, env, me, +r[1]);
        if (method === 'DELETE') return deleteItem(env, me, +r[1]);
        throw new HttpError(405, 'Method not allowed');
    }

    if (path.startsWith('/api/admin/')) {
        if (!me.isAdmin) throw new HttpError(403, 'Only the organizer can do that');
        if (path === '/api/admin/users') {
            if (method === 'GET') return listUsers(env);
            if (method === 'POST') return createUser(request, env);
            throw new HttpError(405, 'Method not allowed');
        }
        if ((r = path.match(/^\/api\/admin\/users\/(\d+)$/))) {
            if (method === 'DELETE') return deleteUser(env, me, +r[1], url.searchParams.get('resetDraw') === '1');
            throw new HttpError(405, 'Method not allowed');
        }
        if ((r = path.match(/^\/api\/admin\/users\/(\d+)\/password$/))) {
            if (method === 'POST') return resetPassword(env, me, +r[1]);
            throw new HttpError(405, 'Method not allowed');
        }
        if (path === '/api/admin/budget') {
            if (method === 'PUT') return setBudget(request, env);
            throw new HttpError(405, 'Method not allowed');
        }
        if (path === '/api/admin/exclusions') {
            if (method === 'POST') return addExclusion(request, env);
            throw new HttpError(405, 'Method not allowed');
        }
        if ((r = path.match(/^\/api\/admin\/exclusions\/(\d+)$/))) {
            if (method === 'DELETE') return deleteExclusion(env, +r[1]);
            throw new HttpError(405, 'Method not allowed');
        }
        if (path === '/api/admin/draw') {
            if (method === 'POST') return runDraw(request, env);
            if (method === 'DELETE') return clearDraw(env);
            throw new HttpError(405, 'Method not allowed');
        }
    }
    throw new HttpError(404, 'Not found');
}

/* ---------------- Account ---------------- */

async function login(request, env, url) {
    const body = await readBody(request);
    const name = typeof body.username === 'string' ? body.username.trim().toLowerCase().slice(0, 60) : '';
    const password = typeof body.password === 'string' ? body.password.slice(0, MAX_PASSWORD) : '';
    if (!name || !password) throw new HttpError(400, 'Enter your username and password');

    const ipKey = `ip:${request.headers.get('cf-connecting-ip') || 'local'}`;
    const userKey = `user:${name}`;
    if ((await throttled(env, userKey, USER_LIMIT)) || (await throttled(env, ipKey, IP_LIMIT))) {
        throw new HttpError(429, 'Too many tries. Wait 15 minutes and try again.');
    }

    let user = await env.DB.prepare('SELECT id, pw_hash, must_change FROM users WHERE username = ?').bind(name).first();
    let ok = false;
    if (user) {
        ok = await checkPassword(password, user.pw_hash);
    } else if (await isFirstAdminLogin(env, name, password)) {
        // The organizer's very first login: create their account from the deployment secrets.
        await env.DB.prepare('INSERT INTO users (username, name, pw_hash, is_admin, must_change) VALUES (?, ?, ?, 1, 1)')
            .bind(name, name, await hashPassword(password)).run();
        user = await env.DB.prepare('SELECT id, must_change FROM users WHERE username = ?').bind(name).first();
        ok = true;
    } else {
        await checkPassword(password, DUMMY_HASH);
    }

    if (!ok) {
        await env.DB.batch([recordFailure(env, userKey), recordFailure(env, ipKey)]);
        throw new HttpError(401, 'Wrong username or password');
    }
    await env.DB.prepare('DELETE FROM login_failures WHERE key = ?').bind(userKey).run();
    // mustChange tells the login page to go straight to the "choose your own password" step.
    return json({ ok: true, mustChange: !!user.must_change }, 200, { 'set-cookie': await startSession(env, url, user.id) });
}

async function isFirstAdminLogin(env, name, password) {
    if (!env.ADMIN_USERNAME || !env.ADMIN_PASSWORD || name !== env.ADMIN_USERNAME.trim().toLowerCase()) return false;
    const admin = await env.DB.prepare('SELECT 1 FROM users WHERE is_admin = 1').first();
    if (admin) return false;
    const [a, b] = await Promise.all([sha256(password), sha256(env.ADMIN_PASSWORD)]);
    return sameBytes(fromB64(a), fromB64(b));
}

async function logout(request, env, url) {
    const token = readCookie(request, COOKIE);
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run();
    return json({ ok: true }, 200, { 'set-cookie': cookieHeader(url, '', 0) });
}

async function changePassword(request, env, url, me) {
    const body = await readBody(request);
    const row = await env.DB.prepare('SELECT pw_hash FROM users WHERE id = ?').bind(me.id).first();
    const key = `pw:${me.id}`;
    if (await throttled(env, key, USER_LIMIT)) throw new HttpError(429, 'Too many tries. Wait 15 minutes and try again.');
    if (typeof body.current !== 'string' || !(await checkPassword(body.current.slice(0, MAX_PASSWORD), row.pw_hash))) {
        await recordFailure(env, key).run();
        throw new HttpError(403, 'Your current password is not right');
    }
    const next = validPassword(body.new, 'New password');
    if (next === body.current) throw new HttpError(400, 'Pick a password you have not been using');

    // A new password signs out every other device, then this one gets a fresh session.
    await env.DB.batch([
        env.DB.prepare('UPDATE users SET pw_hash = ?, must_change = 0 WHERE id = ?').bind(await hashPassword(next), me.id),
        env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(me.id),
        env.DB.prepare('DELETE FROM login_failures WHERE key = ?').bind(key)
    ]);
    return json({ ok: true }, 200, { 'set-cookie': await startSession(env, url, me.id) });
}

/* ---------------- What each person sees ---------------- */

const itemRow = i => ({ id: i.id, name: i.name, link: i.link, note: i.note, price: i.price });

async function state(env, me) {
    const user = { name: me.name, username: me.username, isAdmin: !!me.isAdmin, mustChange: !!me.mustChange };
    if (me.mustChange) return json({ user });

    const [mine, drawn, match, budget] = await env.DB.batch([
        env.DB.prepare('SELECT id, name, link, note, price FROM items WHERE user_id = ? ORDER BY position, id').bind(me.id),
        env.DB.prepare('SELECT 1 AS done FROM assignments LIMIT 1'),
        env.DB.prepare('SELECT u.id, u.name FROM assignments a JOIN users u ON u.id = a.receiver_id WHERE a.giver_id = ?').bind(me.id),
        env.DB.prepare("SELECT value FROM settings WHERE key = 'budget'")
    ]);
    const receiver = match.results[0] || null;
    let recipient = null;
    if (receiver) {
        const items = (await env.DB.prepare('SELECT id, name, link, note, price FROM items WHERE user_id = ? ORDER BY position, id').bind(receiver.id).all()).results;
        recipient = { name: receiver.name, items: items.map(itemRow) };
    }
    return json({
        user,
        items: mine.results.map(itemRow),
        budget: budget.results[0]?.value || '',
        draw: { done: drawn.results.length > 0, recipient }
    });
}

/* ---------------- Wishlist (own list only) ---------------- */

async function ownItem(env, me, itemId) {
    // Someone else's item looks exactly like a missing one.
    const row = await env.DB.prepare('SELECT id FROM items WHERE id = ? AND user_id = ?').bind(itemId, me.id).first();
    if (!row) throw new HttpError(404, 'No such item');
}

async function addItem(request, env, me) {
    const body = await readBody(request);
    const name = text(body.name, 'Gift', 100, true);
    const l = link(body.link);
    const note = text(body.note, 'Note', 200);
    const price = text(body.price, 'Price', 30);

    const count = await env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(position), 0) AS pos FROM items WHERE user_id = ?').bind(me.id).first();
    if (count.n >= 50) throw new HttpError(400, 'Your list is full (50 items)');
    const res = await env.DB.prepare('INSERT INTO items (user_id, name, link, note, price, position) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(me.id, name, l, note, price, count.pos + 1).run();
    return json({ id: res.meta.last_row_id }, 201);
}

async function updateItem(request, env, me, itemId) {
    await ownItem(env, me, itemId);
    const body = await readBody(request);
    await env.DB.prepare('UPDATE items SET name = ?, link = ?, note = ?, price = ? WHERE id = ? AND user_id = ?')
        .bind(text(body.name, 'Gift', 100, true), link(body.link), text(body.note, 'Note', 200), text(body.price, 'Price', 30), itemId, me.id).run();
    return json({ ok: true });
}

async function deleteItem(env, me, itemId) {
    await ownItem(env, me, itemId);
    await env.DB.prepare('DELETE FROM items WHERE id = ? AND user_id = ?').bind(itemId, me.id).run();
    return json({ ok: true });
}

/* ---------------- Organizer ---------------- */

async function listUsers(env) {
    // Deliberately says only whether someone is IN the draw, never who they drew.
    const [users, drawn, budget, rules] = await env.DB.batch([
        env.DB.prepare(
            `SELECT u.id, u.username, u.name, u.is_admin AS isAdmin, u.must_change AS mustChange,
                    (SELECT COUNT(*) FROM items i WHERE i.user_id = u.id) AS itemCount,
                    EXISTS (SELECT 1 FROM assignments a WHERE a.giver_id = u.id) AS inDraw
               FROM users u ORDER BY u.name COLLATE NOCASE`
        ),
        env.DB.prepare('SELECT 1 FROM assignments LIMIT 1'),
        env.DB.prepare("SELECT value FROM settings WHERE key = 'budget'"),
        env.DB.prepare(
            `SELECT e.id, a.name AS aName, b.name AS bName FROM exclusions e
               JOIN users a ON a.id = e.a_id JOIN users b ON b.id = e.b_id ORDER BY a.name COLLATE NOCASE, b.name COLLATE NOCASE`
        )
    ]);
    return json({
        drawDone: drawn.results.length > 0,
        budget: budget.results[0]?.value || '',
        exclusions: rules.results,
        users: users.results.map(u => ({ ...u, isAdmin: !!u.isAdmin, mustChange: !!u.mustChange, inDraw: !!u.inDraw }))
    });
}

async function createUser(request, env) {
    const body = await readBody(request);
    const name = username(body.username);
    const display = text(body.name, 'Name', 60, true);
    const password = body.password ? validPassword(body.password) : tempPassword();

    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
    if (count.n >= 100) throw new HttpError(400, 'That is plenty of people');
    if (await env.DB.prepare('SELECT 1 FROM users WHERE username = ?').bind(name).first()) throw new HttpError(409, 'That username is taken');

    const res = await env.DB.prepare('INSERT INTO users (username, name, pw_hash, is_admin, must_change) VALUES (?, ?, ?, 0, 1)')
        .bind(name, display, await hashPassword(password)).run();
    // The only time the temporary password is ever shown.
    return json({ id: res.meta.last_row_id, username: name, password }, 201);
}

async function resetPassword(env, me, id) {
    const target = await env.DB.prepare('SELECT id, username FROM users WHERE id = ?').bind(id).first();
    if (!target) throw new HttpError(404, 'No such person');
    if (id === me.id) throw new HttpError(400, 'Use "Change password" for your own account');
    const password = tempPassword();
    await env.DB.batch([
        env.DB.prepare('UPDATE users SET pw_hash = ?, must_change = 1 WHERE id = ?').bind(await hashPassword(password), id),
        env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
        env.DB.prepare('DELETE FROM login_failures WHERE key = ?').bind(`user:${target.username}`)
    ]);
    return json({ username: target.username, password });
}

async function deleteUser(env, me, id, resetDraw) {
    if (id === me.id) throw new HttpError(400, 'You cannot remove yourself');
    const target = await env.DB.prepare('SELECT username FROM users WHERE id = ?').bind(id).first();
    if (!target) throw new HttpError(404, 'No such person');
    const drawn = await env.DB.prepare('SELECT 1 FROM assignments LIMIT 1').first();
    // Removing someone mid-draw would leave their Santa with nobody, so the draw has to be redone.
    if (drawn && !resetDraw) throw new HttpError(409, 'The draw has already happened. Removing someone cancels it so you can redo it.');
    // Everything about the person goes at once (the Data Deletion Policy lists exactly this).
    await env.DB.batch([
        env.DB.prepare('DELETE FROM assignments'),
        env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
        env.DB.prepare('DELETE FROM exclusions WHERE a_id = ? OR b_id = ?').bind(id, id),
        env.DB.prepare('DELETE FROM items WHERE user_id = ?').bind(id),
        env.DB.prepare('DELETE FROM login_failures WHERE key IN (?, ?)').bind(`user:${target.username}`, `pw:${id}`),
        env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id)
    ]);
    return json({ ok: true });
}

// Unbiased random integer in [0, n).
function randomBelow(n) {
    const limit = 2 ** 32 - (2 ** 32 % n);
    for (;;) {
        const x = crypto.getRandomValues(new Uint32Array(1))[0];
        if (x < limit) return x % n;
    }
}

function shuffled(list) {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
        const j = randomBelow(i + 1);
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

// Picks a random receiver for every giver. Nobody draws themselves or someone on their "don't match" list.
// First pass also avoids two-person swaps (A buys for B and B buys for A); if the rules make that impossible,
// the second pass allows them. Returns null when no valid draw exists.
function findDraw(ids, banned, allowSwaps) {
    const givers = shuffled(ids);
    const taken = new Set();
    const picked = new Map();
    let steps = 0;
    const place = i => {
        if (i === givers.length) return true;
        if (++steps > 50000) return false; // a safety net; real groups finish in a handful of steps
        const giver = givers[i];
        for (const receiver of shuffled(ids)) {
            if (receiver === giver || taken.has(receiver) || banned.has(`${giver}:${receiver}`)) continue;
            if (!allowSwaps && picked.get(receiver) === giver) continue;
            picked.set(giver, receiver);
            taken.add(receiver);
            if (place(i + 1)) return true;
            picked.delete(giver);
            taken.delete(receiver);
        }
        return false;
    };
    return place(0) ? [...picked] : null;
}

async function runDraw(request, env) {
    const body = await readBody(request).catch(() => ({}));
    const drawn = await env.DB.prepare('SELECT 1 FROM assignments LIMIT 1').first();
    if (drawn && body.redo !== true) throw new HttpError(409, 'The draw has already happened');

    const [people, rules] = (await env.DB.batch([
        env.DB.prepare('SELECT id FROM users'),
        env.DB.prepare('SELECT a_id, b_id FROM exclusions')
    ])).map(r => r.results);
    const ids = people.map(u => u.id);
    if (ids.length < 3) throw new HttpError(400, 'You need at least 3 people to draw names');

    const banned = new Set(rules.flatMap(r => [`${r.a_id}:${r.b_id}`, `${r.b_id}:${r.a_id}`]));
    const result = findDraw(ids, banned, false) || findDraw(ids, banned, true);
    if (!result) throw new HttpError(400, 'Those "don\'t match" rules leave no way to draw everyone. Remove a rule and try again.');

    await env.DB.batch([
        env.DB.prepare('DELETE FROM assignments'),
        ...result.map(([giver, receiver]) => env.DB.prepare('INSERT INTO assignments (giver_id, receiver_id) VALUES (?, ?)').bind(giver, receiver))
    ]);
    return json({ ok: true, people: ids.length });
}

async function clearDraw(env) {
    await env.DB.prepare('DELETE FROM assignments').run();
    return json({ ok: true });
}

/* ---------------- Budget and "don't match" rules ---------------- */

async function setBudget(request, env) {
    const body = await readBody(request);
    const budget = text(body.budget, 'Budget', 40);
    if (!budget) await env.DB.prepare("DELETE FROM settings WHERE key = 'budget'").run();
    else await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('budget', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(budget).run();
    return json({ ok: true, budget });
}

async function addExclusion(request, env) {
    const body = await readBody(request);
    const [x, y] = [body.a, body.b].map(v => (Number.isInteger(v) ? v : NaN));
    if (Number.isNaN(x) || Number.isNaN(y)) throw new HttpError(400, 'Pick two people');
    if (x === y) throw new HttpError(400, 'Pick two different people');
    const [a, b] = x < y ? [x, y] : [y, x];

    const found = (await env.DB.prepare('SELECT id FROM users WHERE id IN (?, ?)').bind(a, b).all()).results;
    if (found.length !== 2) throw new HttpError(404, 'No such person');
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM exclusions').first();
    if (count.n >= 200) throw new HttpError(400, 'That is plenty of rules');
    const res = await env.DB.prepare('INSERT INTO exclusions (a_id, b_id) VALUES (?, ?) ON CONFLICT DO NOTHING').bind(a, b).run();
    if (!res.meta.changes) throw new HttpError(409, 'That rule already exists');
    return json({ id: res.meta.last_row_id }, 201);
}

async function deleteExclusion(env, id) {
    const res = await env.DB.prepare('DELETE FROM exclusions WHERE id = ?').bind(id).run();
    if (!res.meta.changes) throw new HttpError(404, 'No such rule');
    return json({ ok: true });
}
