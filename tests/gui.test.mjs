// Drives the real pages in a real browser: sign in, forced password change, wishlists, draw, reveal.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const BASE = process.env.BASE;
let browser;
before(async () => {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
});
after(async () => { await browser?.close(); });

const newPage = async (options = {}) => {
    const page = await (await browser.newContext(options)).newPage();
    page.on('dialog', d => d.accept()); // confirm() prompts
    return page;
};

// Signs in from the login page. By default it asks to come back to Secret Santa, like following a link to it would.
async function signIn(page, username, password, next = '/secret-santa/') {
    await page.goto(BASE + (next ? `/login?next=${encodeURIComponent(next)}` : '/login'));
    await page.fill('#username', username);
    await page.fill('#password', password);
    await page.click('#submit');
}

async function setPassword(page, current, next) {
    await page.waitForSelector('#dlg[open]');
    await page.fill('#f-current', current);
    await page.fill('#f-new', next);
    await page.fill('#f-again', next);
    await page.click('#dlg-submit');
    await page.waitForSelector('#wishlist');
}

const people = [['Maria', 'maria'], ['Jose', 'jose']];
const temp = {};

test('opening Secret Santa signed out goes to the login page; wrong password shows an error', async () => {
    const page = await newPage();
    await page.goto(BASE + '/secret-santa/');
    assert.match(page.url(), /\/login\?next=/);
    await signIn(page, 'organizer', 'not-the-password', null);
    await page.waitForSelector('#error:not([hidden])');
    assert.match(await page.textContent('#error'), /Wrong username or password/);
    assert.match(page.url(), /\/login$/);
});

test('organizer signs in, picks a password, adds partners and sees temporary passwords once', async () => {
    const page = await newPage();
    await signIn(page, 'organizer', 'first-time-secret');
    await page.waitForSelector('#dlg[open]');
    assert.match(await page.textContent('#dlg-title'), /Choose your own password/);
    assert.equal(await page.isVisible('#dlg-cancel'), false, 'cannot skip the password change');

    await page.fill('#f-current', 'first-time-secret');
    await page.fill('#f-new', 'organizer-own-pass');
    await page.fill('#f-again', 'different-pass');
    await page.click('#dlg-submit');
    await page.waitForSelector('#dlg-error:not([hidden])');
    assert.match(await page.textContent('#dlg-error'), /do not match/);
    await page.fill('#f-again', 'organizer-own-pass');
    await page.click('#dlg-submit');
    await page.waitForSelector('#admin');
    assert.doesNotMatch(await page.textContent('#match'), /null|undefined/, 'no stray text before a budget is set');

    for (const [name, user] of people) {
        await page.click('#add-partner');
        await page.fill('#f-name', name);
        await page.fill('#f-username', user);
        await page.click('#dlg-submit');
        await page.waitForSelector('#secret');
        temp[user] = (await page.textContent('#secret')).trim();
        assert.match(temp[user], /^[a-z2-9]{10}$/);
        await page.click('#dlg-submit'); // Done
        await page.waitForSelector('#dlg:not([open])', { state: 'attached' });
    }
    // Gift budget: set from the organizer panel.
    await page.click('#set-budget');
    await page.fill('#f-budget', '$25');
    await page.click('#dlg-submit');
    await page.waitForSelector('#set-budget:has-text("Budget: $25")');

    // "Don't match" rule: add one, see it listed, remove it again (with only 3 people a rule would make the draw impossible).
    await page.click('#add-rule');
    await page.click('#dlg-submit');
    await page.waitForSelector('#rules .rule-list li');
    assert.match(await page.textContent('#rules .rule-list li'), / and /);
    await page.click('#rules .rule-list li button');
    await page.waitForSelector('#rules .empty');

    assert.equal(await page.isDisabled('#run-draw'), false, 'organizer + 2 partners = 3 people');
    assert.equal(await page.locator('#admin tbody tr').count(), 3);
});

test('partners set a password and write wishlists; the organizer too', async () => {
    for (const [name, user] of people) {
        const page = await newPage();
        await signIn(page, user, temp[user]);
        await setPassword(page, temp[user], `${user}-private-pass`);
        await page.click('#add-item');
        await page.fill('#f-name', `${name}'s <b>gift</b>`);
        await page.fill('#f-link', 'https://example.com/' + user);
        await page.fill('#f-price', '$20');
        await page.click('#dlg-submit');
        await page.waitForSelector('#wishlist .items li');
        assert.equal(await page.locator('#wishlist .items b').count(), 0, 'typed text is never turned into markup');
        assert.equal(await page.isVisible('#admin'), false, 'partners get no organizer panel');
        assert.match(await page.textContent('#wishlist'), /Gift budget: \$25/, 'everyone sees the budget');
        assert.match(await page.textContent('#match'), /Gift budget: \$25/);
        assert.match(await page.textContent('#match'), /not been drawn/);
    }
    const org = await newPage();
    await signIn(org, 'organizer', 'organizer-own-pass');
    await org.waitForSelector('#wishlist');
    await org.click('#add-item');
    await org.fill('#f-name', 'Organizer gift');
    await org.click('#dlg-submit');
    await org.waitForSelector('#wishlist .items li');
});

test('after the draw each person reveals exactly one other list, read-only', async () => {
    const org = await newPage();
    await signIn(org, 'organizer', 'organizer-own-pass');
    await org.click('#run-draw');
    await org.waitForSelector('#redo-draw');
    // The partner table itself carries no match data; who drew whom lives in its own table.
    assert.deepEqual(await org.locator('#users thead th').allTextContents(), ['Name', 'Username', 'Wishlist', 'Status', '']);
    await org.click('#matches summary');
    const organizerView = Object.fromEntries(await org.locator('#match-table tbody tr').evaluateAll(trs => trs.map(tr => [tr.children[0].textContent, tr.children[1].textContent])));
    assert.deepEqual(Object.keys(organizerView).sort(), ['Jose', 'Maria', 'organizer']);

    const seen = [];
    for (const [user, name] of [['maria', 'Maria'], ['jose', 'Jose'], ['organizer', 'organizer']]) {
        const page = await newPage();
        await signIn(page, user, user === 'organizer' ? 'organizer-own-pass' : `${user}-private-pass`);
        await page.waitForSelector('#show-match');
        assert.equal(await page.isVisible('#recipient-name'), false, 'hidden until revealed');
        await page.click('#show-match');
        await page.waitForSelector('#recipient-name', { state: 'visible' });
        const target = (await page.textContent('#recipient-name')).trim();
        assert.notEqual(target.toLowerCase(), name.toLowerCase(), 'not yourself');
        seen.push(target.toLowerCase());
        assert.equal(target, organizerView[name], 'the organizer sees the same match the person sees');
        assert.ok(await page.locator('#reveal .items li').count() >= 1, 'their wishlist is shown');
        assert.equal(await page.locator('#reveal .row-tools').count(), 0, 'no edit buttons on their list');
        await page.click('#hide-match');
        assert.equal(await page.isVisible('#recipient-name'), false);
    }
    assert.deepEqual(seen.sort(), ['jose', 'maria', 'organizer']);
});

test('logging out returns to the login page and the back button does not reopen the app', async () => {
    const page = await newPage();
    await signIn(page, 'maria', 'maria-private-pass');
    await page.waitForSelector('#wishlist');
    await page.click('#logout');
    await page.waitForURL(/\/login$/);
    await page.goto(BASE + '/secret-santa/');
    assert.match(page.url(), /\/login\?next=/);
});

test('the homepage and section pages need no sign-in; only Secret Santa does', async () => {
    const page = await newPage();
    await page.goto(BASE + '/');
    assert.equal(page.url(), BASE + '/');
    assert.match(await page.textContent('h1'), /most wonderful time of the year/);
    const links = await page.locator('.cards a.card').evaluateAll(as => as.map(a => a.getAttribute('href')));
    assert.deepEqual(links, ['/secret-santa/', '/12-days/', '/brewonce/', '/announcements/', '/gallery/']);
    assert.match(await page.textContent('.latest'), /gift exchange is Friday, December 18/);

    for (const href of links.slice(1)) {
        await page.goto(BASE + href);
        assert.equal(page.url(), BASE + href, 'no sign-in needed');
        assert.equal(await page.locator('h1').count(), 1, href);
        await page.click('.topbar a.brand');
        await page.waitForURL(BASE + '/');
    }

    // Secret Santa asks for a sign-in, then opens; its top bar link goes back home.
    await page.click('a.card[href="/secret-santa/"]');
    await page.waitForURL(/\/login\?next=%2Fsecret-santa%2F$/);
    await page.fill('#username', 'maria');
    await page.fill('#password', 'maria-private-pass');
    await page.click('#submit');
    await page.waitForSelector('#wishlist');
    await page.click('.topbar a.brand');
    await page.waitForURL(BASE + '/');
});

test('signing in from the login page alone goes to Secret Santa', async () => {
    const page = await newPage();
    await signIn(page, 'maria', 'maria-private-pass', null);
    await page.waitForURL(BASE + '/secret-santa/');
    await page.waitForSelector('#wishlist');
});

test('opening a section while signed out comes back to it after signing in; outside addresses are ignored', async () => {
    const page = await newPage();
    await page.goto(BASE + '/secret-santa/');
    assert.match(page.url(), /\/login\?next=%2Fsecret-santa%2F$/);
    await page.fill('#username', 'jose');
    await page.fill('#password', 'jose-private-pass');
    await page.click('#submit');
    await page.waitForURL(BASE + '/secret-santa/');
    await page.waitForSelector('#wishlist');

    for (const next of ['https://evil.example/', '//evil.example/', '/\\evil.example/', 'javascript:alert(1)']) {
        const other = await newPage();
        await signIn(other, 'jose', 'jose-private-pass', next);
        await other.waitForURL(BASE + '/secret-santa/');
    }
});

test('the countdown counts to Christmas Day, then says Merry Christmas', async () => {
    const at = async iso => {
        const page = await newPage({ timezoneId: 'America/Los_Angeles' });
        await page.clock.setFixedTime(new Date(iso));
        await page.goto(BASE + '/');
        await page.waitForFunction(() => !document.getElementById('countdown-done').hidden || document.getElementById('cd-days').textContent !== '--');
        return page;
    };
    const read = page => page.$$eval('#countdown-running .unit', us => us.map(u => u.textContent.trim().replace(/\s+/g, ' ')));

    let page = await at('2026-11-22T09:30:15-08:00');
    assert.deepEqual(await read(page), ['32Days', '14Hours', '29Minutes', '45Seconds']);
    assert.equal(await page.getAttribute('#countdown', 'aria-label'), '32 days until Christmas');

    page = await at('2026-12-24T23:58:59-08:00');
    assert.deepEqual(await read(page), ['0Days', '00Hours', '01Minute', '01Second']);

    page = await at('2026-12-25T10:00:00-08:00');
    assert.equal(await page.isVisible('#countdown-running'), false);
    assert.match(await page.textContent('#countdown-done'), /Merry Christmas!/);

    page = await at('2026-12-26T00:00:00-08:00');
    assert.equal(await page.textContent('#cd-days'), '364', 'after Christmas it counts to next year');
});

test('the policies can be read before signing in, starting from the login page', async () => {
    const page = await newPage();
    await page.goto(BASE + '/login');
    assert.match(await page.textContent('#login-legal'), /16 or older/);
    await page.click('#login-legal a[href="/legal/terms"]');
    await page.waitForURL(BASE + '/legal/terms');
    assert.equal(await page.textContent('h1'), 'Terms of Service');
    await page.click('.policy-tabs a[href="/legal/privacy"]');
    await page.waitForURL(BASE + '/legal/privacy');
    assert.equal(await page.getAttribute('.policy-tabs a[aria-current="page"]', 'href'), '/legal/privacy');
    await page.click('.toplink');
    await page.waitForURL(BASE + '/legal/');
    assert.equal(await page.locator('.policy-cards a.card').count(), 5);
});

test('policy pages fit a phone screen without sideways scrolling', async () => {
    const page = await newPage({ viewport: { width: 360, height: 740 } });
    for (const p of ['/login', '/legal/', '/legal/privacy', '/legal/terms', '/legal/cookies', '/legal/retention', '/legal/deletion']) {
        await page.goto(BASE + p);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(overflow <= 0, `${p} scrolls sideways by ${overflow}px`);
    }
    // Jumping to a section from "On this page" leaves its heading in view, below the sticky top bar.
    await page.goto(BASE + '/legal/privacy');
    await page.click('.toc a[href="#rights"]');
    await page.waitForFunction(() => Math.abs(document.querySelector('#rights').getBoundingClientRect().top - 84) < 2);
    const bar = await page.evaluate(() => document.querySelector('.topbar').getBoundingClientRect().bottom);
    const heading = await page.evaluate(() => document.querySelector('#rights h2').getBoundingClientRect().top);
    assert.ok(heading >= bar, `heading at ${heading}px is hidden under the top bar (ends at ${bar}px)`);
});

test('the organizer sees every wishlist, and a match that cannot be swapped is refused with a reason', async () => {
    const org = await newPage();
    await signIn(org, 'organizer', 'organizer-own-pass');
    await org.waitForSelector('#admin');
    await org.click('#wishlists summary');
    assert.equal(await org.locator('#wishlists .person-list').count(), 3);
    assert.ok(await org.locator('#wishlists .items li').count() >= 3, 'everyone\'s gifts are listed');
    assert.equal(await org.locator('#wishlists .row-tools').count(), 0, 'read-only: the organizer cannot edit other people\'s lists');

    // With three people there is only one circle, so swapping anyone is refused (it would leave someone buying for themselves).
    await org.click('#matches summary');
    await org.click('#match-table tr[data-giver="Maria"] button');
    await org.waitForSelector('#dlg[open]');
    const options = await org.$$eval('#f-receiver option', os => os.map(o => ({ v: o.value, t: o.text, sel: o.selected })));
    assert.equal(options.length, 2, 'cannot pick themselves');
    assert.equal(options.filter(o => o.sel).length, 1, 'the current match starts selected');
    await org.selectOption('#f-receiver', options.find(o => !o.sel).v);
    await org.click('#dlg-submit');
    await org.waitForSelector('#dlg-error:not([hidden])');
    assert.match(await org.textContent('#dlg-error'), /buying for themselves/);
    await org.click('#dlg-cancel');
});

test('opening it up shows every match and wishlist to everyone; hiding it puts the secret back', async () => {
    const org = await newPage();
    await signIn(org, 'organizer', 'organizer-own-pass');
    await org.waitForSelector('#toggle-reveal');
    const maria = await newPage();
    await signIn(maria, 'maria', 'maria-private-pass');
    await maria.waitForSelector('#wishlist');
    assert.equal(await maria.locator('#everyone').count(), 0, 'closed by default');
    assert.match(await maria.textContent('#wishlist'), /Your Secret Santa and the organizer can see it/);

    await org.click('#toggle-reveal');
    await org.waitForSelector('#toggle-reveal:has-text("Hide matches again")');
    await maria.reload();
    await maria.waitForSelector('#everyone');
    assert.equal(await maria.locator('#everyone .person-list').count(), 3);
    const text = await maria.textContent('#everyone');
    assert.match(text, /Their Secret Santa: /);
    assert.ok(await maria.locator('#everyone .items li').count() >= 3, 'wishlists are there');
    assert.equal(await maria.locator('#everyone .row-tools').count(), 0, 'and cannot be edited');

    await org.click('#toggle-reveal');
    await org.waitForSelector('#toggle-reveal:has-text("Open it up")');
    await maria.reload();
    await maria.waitForSelector('#wishlist');
    assert.equal(await maria.locator('#everyone').count(), 0, 'hidden again');
});

test('a late joiner can be added to the draw, and removing someone patches the draw instead of cancelling it', async () => {
    const org = await newPage();
    await signIn(org, 'organizer', 'organizer-own-pass');
    await org.waitForSelector('#add-partner');
    await org.click('#add-partner');
    await org.fill('#f-name', 'Tess');
    await org.fill('#f-username', 'tess');
    await org.click('#dlg-submit');
    await org.waitForSelector('#secret');
    await org.click('#dlg-submit');
    await org.waitForSelector('#dlg:not([open])', { state: 'attached' });

    await org.click('#matches summary');
    const tess = org.locator('#match-table tr[data-giver="Tess"]');
    assert.match(await tess.textContent(), /no match yet/);
    await tess.locator('button').click();
    await org.waitForSelector('#dlg[open]');
    assert.match(await org.textContent('#dlg-title'), /Add Tess to the draw/);
    await org.click('#dlg-submit');
    await org.waitForSelector('#notice');
    assert.equal(await org.locator('#notice li').count(), 2, 'two people\'s matches changed');
    await org.click('#dlg-submit'); // Done
    await org.waitForSelector('#dlg:not([open])', { state: 'attached' });
    assert.doesNotMatch(await org.textContent('#match-table'), /no match yet/);
    assert.equal(await org.locator('#matches[open]').count(), 1, 'the section stays open after a change');

    // Removing her patches the draw: it is not cancelled, and the other three keep a match.
    await org.click('#users tr[data-username="tess"] button.danger');
    await org.waitForSelector('#notice');
    assert.match(await org.textContent('#dlg-title'), /check again/);
    await org.click('#dlg-submit');
    await org.waitForSelector('#dlg:not([open])', { state: 'attached' });
    assert.equal(await org.locator('#redo-draw').count(), 1, 'the draw is still there');
    assert.equal(await org.locator('#match-table tbody tr').count(), 3);
    assert.doesNotMatch(await org.textContent('#match-table'), /no match yet/);
});
