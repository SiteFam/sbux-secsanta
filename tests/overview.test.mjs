// The organizer's view of the draw and wishlists, reassigning, patching the draw when someone leaves,
// and opening everything up for everyone after the exchange.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';

const BASE = process.env.BASE;

async function call(cookie, method, path, body) {
    const headers = cookie ? { cookie } : {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(BASE + path, { method, headers, redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    return { status: res.status, data: await res.json().catch(() => null), cookie: set ? set.split(';')[0] : null };
}

const PARTNERS = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
const displayName = p => (p === 'organizer' ? 'organizer' : p.toUpperCase());
const jar = {};   // key -> cookie
const ids = {};   // display name -> user id
let admin;
const alive = new Set(); // display names still on the site

async function addPartner(key, name) {
    const made = await call(admin, 'POST', '/api/admin/users', { name, username: `partner-${key}` });
    assert.equal(made.status, 201);
    const login = await call(null, 'POST', '/api/login', { username: `partner-${key}`, password: made.data.password });
    jar[key] = (await call(login.cookie, 'POST', '/api/password', { current: made.data.password, new: `${key}-private-pass` })).cookie;
    ids[name] = made.data.id;
    alive.add(name);
}

before(async () => {
    const first = await call(null, 'POST', '/api/login', { username: 'organizer', password: 'first-time-secret' });
    admin = (await call(first.cookie, 'POST', '/api/password', { current: 'first-time-secret', new: 'organizer-own-pass' })).cookie;
    jar.organizer = admin;
    alive.add('organizer');
    for (const p of PARTNERS) await addPartner(p, displayName(p));
    for (const u of (await call(admin, 'GET', '/api/admin/users')).data.users) ids[u.name] = u.id;
    // Everyone writes a wishlist of their own.
    for (const key of ['organizer', ...PARTNERS]) {
        assert.equal((await call(jar[key], 'POST', '/api/items', { name: `${displayName(key)}'s gift`, price: '$10' })).status, 201);
    }
});

/* ---------- helpers ---------- */
const overview = async () => (await call(admin, 'GET', '/api/admin/overview')).data;
const matchMap = ov => Object.fromEntries(ov.matches.map(m => [m.giver, m.receiver]));
const put = (path, body) => call(admin, 'PUT', path, body);
const swap = (giver, receiver) => put('/api/admin/match', { giverId: ids[giver], receiverId: ids[receiver] });

// Everyone is bought for exactly once, nobody buys for themselves, and exactly the people still here are in it.
function assertValid(map, label = '') {
    const names = [...alive].sort();
    assert.deepEqual(Object.keys(map).sort(), names, `${label}: everyone buys for someone`);
    assert.deepEqual(Object.values(map).sort(), names, `${label}: everyone is bought for exactly once`);
    for (const [g, r] of Object.entries(map)) assert.notEqual(g, r, `${label}: ${g} buys for themselves`);
}

// What each signed-in person actually sees as their own match.
async function seenByEachPerson() {
    const out = {};
    for (const name of alive) {
        const key = name === 'organizer' ? 'organizer' : name.toLowerCase();
        const s = (await call(jar[key], 'GET', '/api/state')).data;
        out[name] = s.draw.recipient?.name ?? null;
    }
    return out;
}

async function snapshot() {
    const ov = await overview();
    return JSON.stringify({ matches: matchMap(ov), people: ov.people });
}

/* ---------- who can use it ---------- */
test('only the organizer can see the draw, change it, or open it up', async () => {
    for (const [m, p, b] of [
        ['GET', '/api/admin/overview'],
        ['PUT', '/api/admin/match', { giverId: 1, receiverId: 2 }],
        ['PUT', '/api/admin/reveal', { open: true }]
    ]) {
        assert.equal((await call(jar.p1, m, p, b)).status, 403, `partner: ${m} ${p}`);
        assert.equal((await call(null, m, p, b)).status, 401, `signed out: ${m} ${p}`);
    }
    assert.equal((await call(jar.p1, 'DELETE', `/api/admin/users/${ids.P2}?keepDraw=1`)).status, 403);
});

test('before the draw there are no matches, but the organizer can already see every wishlist', async () => {
    const ov = await overview();
    assert.deepEqual(ov.matches, []);
    assert.equal(ov.people.length, 7);
    for (const p of ov.people) assert.equal(p.items[0].name, `${p.name}'s gift`);
    assert.equal((await put('/api/admin/match', { giverId: ids.P1, receiverId: ids.P2 })).status, 400, 'nothing to change yet');
    assert.equal((await put('/api/admin/reveal', { open: true })).status, 400, 'nothing to open up yet');
});

test('the organizer\'s overview matches exactly what each person sees', async () => {
    assert.equal((await call(admin, 'POST', '/api/admin/draw', {})).status, 200);
    const ov = await overview();
    const map = matchMap(ov);
    assertValid(map, 'after the draw');
    assert.deepEqual(await seenByEachPerson(), map);
    // The wishlists shown are the real ones.
    for (const p of ov.people) {
        const key = p.name === 'organizer' ? 'organizer' : p.name.toLowerCase();
        const own = (await call(jar[key], 'GET', '/api/state')).data.items;
        assert.deepEqual(p.items, own, `${p.name}'s list`);
    }
});

test('looking, opening and hiding change nothing: matches and wishlists stay exactly as they were', async () => {
    const before = await snapshot();
    await overview();
    await overview();
    assert.equal((await put('/api/admin/reveal', { open: true })).status, 200);
    await call(jar.p1, 'GET', '/api/everyone');
    assert.equal((await put('/api/admin/reveal', { open: false })).status, 200);
    assert.equal(await snapshot(), before);
});

/* ---------- opening it up ---------- */
test('it stays closed until the organizer opens it, then everyone sees every match and wishlist', async () => {
    assert.equal((await call(jar.p1, 'GET', '/api/everyone')).status, 403);
    assert.equal((await call(admin, 'GET', '/api/everyone')).status, 403, 'closed means closed for everyone');
    assert.equal((await call(null, 'GET', '/api/everyone')).status, 401);
    assert.equal((await call(jar.p1, 'GET', '/api/state')).data.revealed, false);
    const closedBody = JSON.stringify((await call(jar.p1, 'GET', '/api/everyone')).data);
    assert.ok(!/P2|P3|santa/i.test(closedBody), 'a refusal reveals nothing');

    assert.equal((await put('/api/admin/reveal', { open: 'yes' })).status, 400);
    assert.equal((await put('/api/admin/reveal', { open: true })).status, 200);
    assert.equal((await call(jar.p1, 'GET', '/api/state')).data.revealed, true);
    assert.equal((await call(admin, 'GET', '/api/admin/users')).data.revealed, true);

    const map = matchMap(await overview());
    const open = (await call(jar.p3, 'GET', '/api/everyone')).data;
    assert.equal(open.people.length, 7);
    for (const p of open.people) {
        const santa = Object.keys(map).find(g => map[g] === p.name);
        assert.equal(p.santa, santa, `${p.name}'s Secret Santa`);
        assert.equal(p.items[0].name, `${p.name}'s gift`);
    }
    assert.ok(!JSON.stringify(open).includes('partner-'), 'usernames are not part of it');

    assert.equal((await put('/api/admin/reveal', { open: false })).status, 200);
    assert.equal((await call(jar.p3, 'GET', '/api/everyone')).status, 403, 'hidden again');
    assert.equal((await call(jar.p3, 'GET', '/api/state')).data.revealed, false);
});

test('a new draw closes the reveal, so nobody sees matches that are about to change', async () => {
    assert.equal((await put('/api/admin/reveal', { open: true })).status, 200);
    assert.equal((await call(admin, 'POST', '/api/admin/draw', { redo: true })).status, 200);
    assert.equal((await call(jar.p1, 'GET', '/api/everyone')).status, 403);
    assertValid(matchMap(await overview()), 'after redrawing');
});

/* ---------- changing a match ---------- */
test('changing a match checks its input', async () => {
    assert.equal((await put('/api/admin/match', { giverId: ids.P1, receiverId: ids.P1 })).status, 400, 'not themselves');
    assert.equal((await put('/api/admin/match', { giverId: 'P1', receiverId: ids.P2 })).status, 400);
    assert.equal((await put('/api/admin/match', { giverId: ids.P1 })).status, 400);
    assert.equal((await put('/api/admin/match', { giverId: ids.P1, receiverId: 99999 })).status, 404);
});

test('picking the match someone already has changes nothing', async () => {
    const before = await snapshot();
    const map = matchMap(await overview());
    const r = await swap('P1', map.P1);
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.changes, []);
    assert.equal(await snapshot(), before);
});

test('a change that would leave someone buying for themselves is refused, and nothing changes', async () => {
    const before = await snapshot();
    const map = matchMap(await overview());
    // P1 buys for A, A buys for B. Giving P1 the person B would leave A buying for A.
    const a = map.P1;
    const r = await swap('P1', map[a]);
    assert.equal(r.status, 400);
    assert.match(r.data.error, /buying for themselves/);
    assert.equal(await snapshot(), before);
});

test('changing a match swaps two people, so everyone still has exactly one match and nothing else moves', async () => {
    const before = matchMap(await overview());
    const old = before.P1;
    const target = Object.keys(before).find(n => n !== 'P1' && n !== old && before[old] !== n);
    const holder = Object.keys(before).find(g => before[g] === target);

    const r = await swap('P1', target);
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.changes.map(c => c.giver).sort(), ['P1', holder].sort());

    const after = matchMap(await overview());
    assertValid(after, 'after the swap');
    assert.equal(after.P1, target);
    assert.equal(after[holder], old, 'whoever was buying for the target now buys for P1\'s old match');
    for (const g of Object.keys(before).filter(g => g !== 'P1' && g !== holder)) assert.equal(after[g], before[g], `${g} is untouched`);
    assert.deepEqual(await seenByEachPerson(), after, 'and each person sees the new match');
});

test('changing matches leaves wishlists and rules alone', async () => {
    const lists = JSON.stringify((await overview()).people);
    const rules = JSON.stringify((await call(admin, 'GET', '/api/admin/users')).data.exclusions);
    await swap('P2', matchMap(await overview()).P3).then(() => {});
    assert.equal(JSON.stringify((await overview()).people), lists);
    assert.equal(JSON.stringify((await call(admin, 'GET', '/api/admin/users')).data.exclusions), rules);
    assertValid(matchMap(await overview()), 'still valid');
});

/* ---------- someone joins late ---------- */
test('someone who joins after the draw can be slotted in without redrawing', async () => {
    await addPartner('late', 'Late');
    const before = matchMap(await overview());
    assert.equal(before.Late, undefined, 'no match yet');
    assert.equal((await call(jar.late, 'GET', '/api/state')).data.draw.recipient, null);
    assert.equal((await swap('P1', 'Late')).status, 400, 'nobody can be sent to a person who is not in the draw yet');

    const r = await swap('Late', 'P4');
    assert.equal(r.status, 200);
    assert.equal(r.data.changes.length, 2);
    const after = matchMap(await overview());
    assertValid(after, 'after adding Late');
    assert.equal(after.Late, 'P4');
    assert.deepEqual(await seenByEachPerson(), after);
    const changed = Object.keys(after).filter(g => after[g] !== before[g]);
    assert.equal(changed.length, 2, 'only the new person and the one who now buys for them changed');
});

/* ---------- someone leaves ---------- */
async function removeKeeping(name) {
    const before = matchMap(await overview());
    const r = await call(admin, 'DELETE', `/api/admin/users/${ids[name]}?keepDraw=1`);
    assert.equal(r.status, 200, `remove ${name}`);
    alive.delete(name);
    return { before, res: r.data, after: matchMap(await overview()) };
}

test('leaving after the draw without choosing is still refused, and cancelling still works', async () => {
    assert.equal((await call(admin, 'DELETE', `/api/admin/users/${ids.P5}`)).status, 409);
    await addPartner('tmp', 'Tmp');
    assert.equal((await call(admin, 'DELETE', `/api/admin/users/${ids.Tmp}?resetDraw=1`)).status, 200);
    alive.delete('Tmp');
    assert.equal((await call(jar.p1, 'GET', '/api/state')).data.draw.done, false, 'reset cancels the draw');
    assert.equal((await call(admin, 'POST', '/api/admin/draw', {})).status, 200);
    assertValid(matchMap(await overview()), 'after redrawing');
});

test('removing someone who has no match yet leaves the whole draw alone', async () => {
    await addPartner('ghost', 'Ghost');
    const before = await snapshot();
    const { res } = await removeKeeping('Ghost');
    assert.equal(res.cancelled, false);
    assert.deepEqual(res.changes, []);
    assert.equal((await snapshot()).includes('Ghost'), false);
    assert.notEqual(await snapshot(), before, 'only their wishlist went with them');
    assertValid(matchMap(await overview()));
});

test('removing someone closes the gap: only the person who was buying for them gets a new match', async () => {
    const { before, res, after } = await removeKeeping('P5');
    const santa = Object.keys(before).find(g => before[g] === 'P5');
    assert.equal(res.cancelled, false);
    assert.deepEqual(res.changes, [{ giver: santa, receiver: before.P5 }]);
    assertValid(after, 'after P5 left');
    assert.equal(after[santa], before.P5, 'their Santa takes over their match');
    for (const g of Object.keys(after).filter(g => g !== santa)) assert.equal(after[g], before[g], `${g} keeps their match`);
    assert.deepEqual(await seenByEachPerson(), after);
});

test('removing half of a two-person swap does not strand the other half', async () => {
    // Make two people buy for each other: ask one to buy for their own Santa.
    let pair = null;
    for (const g of alive) {
        if (g === 'organizer') continue; // the organizer cannot be removed, so they cannot be the one who leaves
        const o = matchMap(await overview())[g];
        const r = await swap(o, g);
        if (r.status === 200) { pair = [g, o]; break; }
    }
    assert.ok(pair, 'found a way to make a swap');
    const [g, o] = pair;
    const m = matchMap(await overview());
    assert.equal(m[g], o);
    assert.equal(m[o], g, 'a two-person swap exists');
    assertValid(m, 'with a swap');

    const { before, res, after } = await removeKeeping(g);
    assertValid(after, 'after half of a swap left');
    assert.equal(res.cancelled, false);
    assert.equal(res.changes.length, 2, 'the stranded person and one other pair are re-linked');
    const changed = Object.keys(after).filter(n => after[n] !== before[n]);
    assert.equal(changed.length, 2, 'everyone else is untouched');
});

test('removing people one by one keeps the draw valid until too few are left, then cancels it', async () => {
    assert.equal((await put('/api/admin/reveal', { open: true })).status, 200);
    for (;;) {
        const next = [...alive].find(n => n !== 'organizer');
        const remainingAfter = alive.size - 1;
        const { res, after } = await removeKeeping(next);
        if (remainingAfter >= 3) {
            assert.equal(res.cancelled, false, `${remainingAfter} people left`);
            assertValid(after, `${remainingAfter} left`);
        } else {
            assert.equal(res.cancelled, true, 'two people cannot make a Secret Santa');
            assert.deepEqual(after, {});
            break;
        }
    }
    const s = (await call(admin, 'GET', '/api/state')).data;
    assert.equal(s.draw.done, false);
    assert.equal(s.revealed, false, 'a cancelled draw is closed too');
});
