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
const NAMES = { organizer: 'organizer', ...Object.fromEntries(PARTNERS.map(p => [p, p.toUpperCase()])) };
const jar = {};
const ids = {};
let admin;

before(async () => {
    const first = await call(null, 'POST', '/api/login', { username: 'organizer', password: 'first-time-secret' });
    admin = (await call(first.cookie, 'POST', '/api/password', { current: 'first-time-secret', new: 'organizer-own-pass' })).cookie;
    jar.organizer = admin;
    for (const p of PARTNERS) {
        const made = await call(admin, 'POST', '/api/admin/users', { name: p.toUpperCase(), username: `partner-${p}` });
        const login = await call(null, 'POST', '/api/login', { username: `partner-${p}`, password: made.data.password });
        jar[p] = (await call(login.cookie, 'POST', '/api/password', { current: made.data.password, new: `${p}-private-pass` })).cookie;
    }
    for (const u of (await call(admin, 'GET', '/api/admin/users')).data.users) ids[u.username.replace('partner-', '')] = u.id;
});

const rule = (a, b) => call(admin, 'POST', '/api/admin/exclusions', { a: ids[a], b: ids[b] });
async function matches() {
    const m = {};
    for (const u of Object.keys(NAMES)) m[u] = (await call(jar[u], 'GET', '/api/state')).data.draw.recipient.name;
    return m;
}
const nameToUser = Object.fromEntries(Object.entries(NAMES).map(([u, n]) => [n, u]));

test('the organizer sets a gift budget that every partner sees', async () => {
    assert.equal((await call(jar.p1, 'GET', '/api/state')).data.budget, '');
    assert.equal((await call(admin, 'PUT', '/api/admin/budget', { budget: '$25' })).status, 200);
    for (const u of ['p1', 'p6', 'organizer']) assert.equal((await call(jar[u], 'GET', '/api/state')).data.budget, '$25');
    assert.equal((await call(admin, 'GET', '/api/admin/users')).data.budget, '$25');

    assert.equal((await call(admin, 'PUT', '/api/admin/budget', { budget: '$20 to $30' })).status, 200);
    assert.equal((await call(jar.p1, 'GET', '/api/state')).data.budget, '$20 to $30');
    assert.equal((await call(admin, 'PUT', '/api/admin/budget', { budget: 'x'.repeat(41) })).status, 400);
    assert.equal((await call(admin, 'PUT', '/api/admin/budget', { budget: 5 })).status, 400);
    assert.equal((await call(jar.p1, 'GET', '/api/state')).data.budget, '$20 to $30', 'bad input changed nothing');

    assert.equal((await call(admin, 'PUT', '/api/admin/budget', { budget: '' })).status, 200);
    assert.equal((await call(jar.p1, 'GET', '/api/state')).data.budget, '', 'empty clears it');
});

test('partners cannot change the budget or the rules', async () => {
    assert.equal((await call(jar.p1, 'PUT', '/api/admin/budget', { budget: '$1' })).status, 403);
    assert.equal((await call(jar.p1, 'POST', '/api/admin/exclusions', { a: ids.p1, b: ids.p2 })).status, 403);
    assert.equal((await call(jar.p1, 'DELETE', '/api/admin/exclusions/1')).status, 403);
    assert.equal((await call(admin, 'GET', '/api/admin/users')).data.exclusions.length, 0);
});

test('rules are validated and work in both directions', async () => {
    assert.equal((await rule('p1', 'p2')).status, 201);
    assert.equal((await rule('p2', 'p1')).status, 409, 'reversed duplicate is the same rule');
    assert.equal((await rule('p1', 'p2')).status, 409);
    assert.equal((await call(admin, 'POST', '/api/admin/exclusions', { a: ids.p1, b: ids.p1 })).status, 400);
    assert.equal((await call(admin, 'POST', '/api/admin/exclusions', { a: ids.p1, b: 99999 })).status, 404);
    assert.equal((await call(admin, 'POST', '/api/admin/exclusions', { a: 'p1', b: 'p2' })).status, 400);
    assert.equal((await call(admin, 'DELETE', '/api/admin/exclusions/99999')).status, 404);

    const list = (await call(admin, 'GET', '/api/admin/users')).data.exclusions;
    assert.equal(list.length, 1);
    assert.deepEqual([list[0].aName, list[0].bName].sort(), ['P1', 'P2']);
});

test('partners never see the rules', async () => {
    for (const u of ['p1', 'p2', 'p3']) {
        const body = JSON.stringify((await call(jar[u], 'GET', '/api/state')).data);
        assert.ok(!/exclusion|rule|aName/i.test(body), `${u} sees no rules`);
    }
});

test('across many draws, nobody gets themselves or someone they are matched against', async () => {
    assert.equal((await rule('p3', 'p4')).status, 201);
    assert.equal((await rule('organizer', 'p5')).status, 201);
    const banned = [['p1', 'p2'], ['p3', 'p4'], ['organizer', 'p5']];

    assert.equal((await call(admin, 'POST', '/api/admin/draw', {})).status, 200);
    const seen = new Set();
    for (let i = 0; i < 25; i++) {
        if (i) assert.equal((await call(admin, 'POST', '/api/admin/draw', { redo: true })).status, 200);
        const m = await matches();
        for (const [giver, name] of Object.entries(m)) assert.notEqual(nameToUser[name], giver, 'not yourself');
        assert.equal(new Set(Object.values(m)).size, 7, 'everyone is drawn exactly once');
        for (const [x, y] of banned) {
            assert.notEqual(nameToUser[m[x]], y, `${x} did not draw ${y}`);
            assert.notEqual(nameToUser[m[y]], x, `${y} did not draw ${x}`);
        }
        for (const [giver, name] of Object.entries(m)) assert.notEqual(nameToUser[m[nameToUser[name]]], giver, 'no two-person swaps');
        seen.add(JSON.stringify(m));
    }
    assert.ok(seen.size > 5, 'results vary between draws');
});

test('adding a rule after the draw leaves the current draw alone', async () => {
    const before = await matches();
    assert.equal((await rule('p5', 'p6')).status, 201);
    assert.deepEqual(await matches(), before);
});

test('an impossible set of rules is refused and the existing draw survives', async () => {
    const before = await matches();
    // The organizer cannot be matched with anyone at all.
    for (const p of ['p1', 'p2', 'p3', 'p4', 'p6']) assert.equal((await rule('organizer', p)).status, 201);
    const r = await call(admin, 'POST', '/api/admin/draw', { redo: true });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /rules/i);
    assert.deepEqual(await matches(), before, 'a failed draw changes nothing');
});

test('rules can be removed, and removing a partner removes their rules', async () => {
    let list = (await call(admin, 'GET', '/api/admin/users')).data.exclusions;
    const withOrganizer = list.filter(r => [r.aName, r.bName].includes('organizer'));
    for (const r of withOrganizer) assert.equal((await call(admin, 'DELETE', `/api/admin/exclusions/${r.id}`)).status, 200);
    assert.equal((await call(admin, 'POST', '/api/admin/draw', { redo: true })).status, 200, 'drawable again');

    assert.equal((await call(admin, 'DELETE', `/api/admin/users/${ids.p5}?resetDraw=1`)).status, 200);
    list = (await call(admin, 'GET', '/api/admin/users')).data.exclusions;
    assert.ok(list.every(r => ![r.aName, r.bName].includes('P5')), 'P5 is in no rules any more');
    assert.deepEqual(list.map(r => [r.aName, r.bName].sort().join('+')).sort(), ['P1+P2', 'P3+P4']);
});
