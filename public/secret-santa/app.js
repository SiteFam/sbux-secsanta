const state = { data: null, admin: null };

/* ---------- Small helpers ---------- */
// Builds DOM with textContent only, so anything typed by a partner can never become markup.
function h(tag, props = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
    return el;
}
const $ = id => document.getElementById(id);

let toastTimer;
function toast(message, isError) {
    const t = $('toast');
    t.textContent = message;
    t.className = 'toast' + (isError ? ' error' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}

async function api(method, path, body) {
    const res = await fetch(path, {
        method,
        headers: body ? { 'content-type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { location.href = '/login?next=/secret-santa/'; throw new Error('Signed out'); }
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
}

/* ---------- Dialog ---------- */
// fields: [{name, label, type, value, required, maxlength, help}]
function openDialog({ title, hint, fields, submit = 'Save', onSubmit, cancellable = true }) {
    const dlg = $('dlg');
    const form = $('dlg-form');
    $('dlg-title').textContent = title;
    $('dlg-hint').hidden = !hint;
    $('dlg-hint').textContent = hint || '';
    $('dlg-error').hidden = true;
    $('dlg-submit').textContent = submit;
    $('dlg-submit').disabled = false;
    $('dlg-cancel').hidden = !cancellable;

    const box = $('dlg-fields');
    box.replaceChildren();
    for (const f of fields) {
        const id = 'f-' + f.name;
        let input;
        if (f.type === 'textarea') {
            input = h('textarea', { id, name: f.name, maxlength: f.maxlength });
        } else if (f.type === 'select') {
            input = h('select', { id, name: f.name }, f.options.map(([v, label]) => h('option', { value: v }, label)));
        } else {
            input = h('input', { id, name: f.name, type: f.type || 'text', maxlength: f.maxlength, required: f.required, autocomplete: f.autocomplete || 'off', autocapitalize: 'none', spellcheck: 'false' });
        }
        // A dropdown keeps its first option selected unless a value is given; assigning '' would select nothing.
        if (f.type !== 'select' || f.value) input.value = f.value || '';
        box.append(h('div', { class: 'field' }, h('label', { for: id }, f.label), input, f.help ? h('div', { class: 'help' }, f.help) : null));
    }

    form.onsubmit = async e => {
        e.preventDefault();
        const values = {};
        // Passwords are taken exactly as typed; spaces count.
        for (const f of fields) values[f.name] = f.type === 'password' ? form.elements[f.name].value : form.elements[f.name].value.trim();
        for (const f of fields) {
            if (f.required && !values[f.name]) {
                showDialogError(`${f.label} is required`);
                form.elements[f.name].focus();
                return;
            }
        }
        $('dlg-submit').disabled = true;
        try {
            const keepOpen = await onSubmit(values);
            if (keepOpen !== 'keep-open') dlg.close();
            await load();
        } catch (err) {
            showDialogError(err.message);
            $('dlg-submit').disabled = false;
        }
    };
    $('dlg-cancel').onclick = () => dlg.close();
    dlg.oncancel = e => { if (!cancellable) e.preventDefault(); };
    if (!dlg.open) dlg.showModal();
    const first = form.querySelector('input, textarea');
    if (first) first.focus();
}

function showDialogError(message) {
    const el = $('dlg-error');
    el.textContent = message;
    el.hidden = false;
}

// A one-off message with a copyable secret, e.g. a temporary password.
function showSecret({ title, hint, secret }) {
    const dlg = $('dlg');
    $('dlg-title').textContent = title;
    $('dlg-hint').hidden = false;
    $('dlg-hint').textContent = hint;
    $('dlg-error').hidden = true;
    $('dlg-fields').replaceChildren(h('div', { class: 'secret-pw', id: 'secret' }, secret));
    $('dlg-cancel').hidden = true;
    $('dlg-submit').textContent = 'Done';
    $('dlg-submit').disabled = false;
    $('dlg-form').onsubmit = e => { e.preventDefault(); dlg.close(); };
    if (!dlg.open) dlg.showModal();
}

/* ---------- Dialog flows ---------- */
function changePasswordDialog(forced) {
    openDialog({
        title: forced ? 'Choose your own password' : 'Change password',
        hint: forced ? 'You are using a temporary password. Pick one only you know (at least 8 characters).' : 'At least 8 characters. Other devices will be signed out.',
        cancellable: !forced,
        fields: [
            { name: 'current', label: forced ? 'Temporary password' : 'Current password', type: 'password', required: true, autocomplete: 'current-password', maxlength: 128 },
            { name: 'new', label: 'New password', type: 'password', required: true, autocomplete: 'new-password', maxlength: 128 },
            { name: 'again', label: 'New password again', type: 'password', required: true, autocomplete: 'new-password', maxlength: 128 }
        ],
        submit: 'Save password',
        onSubmit: async v => {
            if (v.new !== v.again) throw new Error('The new passwords do not match');
            await api('POST', '/api/password', { current: v.current, new: v.new });
            toast('Password updated');
        }
    });
}

const itemFields = (item = {}) => [
    { name: 'name', label: 'Gift', value: item.name, required: true, maxlength: 100 },
    { name: 'link', label: 'Link (optional)', type: 'url', value: item.link, maxlength: 500 },
    { name: 'price', label: 'Rough price (optional)', value: item.price, maxlength: 30 },
    { name: 'note', label: 'Notes (optional)', type: 'textarea', value: item.note, maxlength: 200, help: 'Size, color, favorite flavor…' }
];

function addItemDialog() {
    openDialog({ title: 'Add to your wishlist', fields: itemFields(), submit: 'Add', onSubmit: async v => { await api('POST', '/api/items', v); toast('Added'); } });
}

function editItemDialog(item) {
    openDialog({ title: 'Edit gift', fields: itemFields(item), onSubmit: async v => { await api('PATCH', `/api/items/${item.id}`, v); toast('Saved'); } });
}

function addPartnerDialog() {
    openDialog({
        title: 'Add a partner',
        hint: 'You will get a temporary password to give them. They pick their own the first time they sign in.',
        fields: [
            { name: 'name', label: 'Name', required: true, maxlength: 60, help: 'Shown to their Secret Santa, e.g. "Maria G."' },
            { name: 'username', label: 'Username', required: true, maxlength: 30, help: 'Letters, numbers, dots, dashes. Not case-sensitive.' }
        ],
        submit: 'Add partner',
        onSubmit: async v => {
            const made = await api('POST', '/api/admin/users', v);
            showSecret({ title: `Give ${v.name} these details`, hint: `Username: ${made.username}. This password is shown once.`, secret: made.password });
            return 'keep-open';
        }
    });
}

function budgetDialog(current) {
    openDialog({
        title: 'Gift budget',
        hint: 'Shown to everyone on their page. Leave it empty to hide it.',
        fields: [{ name: 'budget', label: 'Budget', value: current, maxlength: 40, help: 'For example: $25, or "$20 to $30".' }],
        onSubmit: async v => { await api('PUT', '/api/admin/budget', { budget: v.budget }); toast(v.budget ? 'Budget saved' : 'Budget cleared'); }
    });
}

function addRuleDialog(users) {
    const options = users.map(u => [String(u.id), u.name]);
    openDialog({
        title: "Don't match these two",
        hint: 'Neither person will be drawn for the other. Good for couples or people who already exchange gifts. Applies the next time you draw.',
        fields: [
            { name: 'a', label: 'First person', type: 'select', options },
            { name: 'b', label: 'Second person', type: 'select', options: [...options.slice(1), options[0]] }
        ],
        submit: 'Add rule',
        onSubmit: async v => {
            await api('POST', '/api/admin/exclusions', { a: Number(v.a), b: Number(v.b) });
            toast('Rule added');
        }
    });
}

async function removeRule(rule) {
    try { await api('DELETE', `/api/admin/exclusions/${rule.id}`); toast('Rule removed'); await load(); } catch (err) { toast(err.message, true); }
}

async function resetPassword(u) {
    if (!confirm(`Reset ${u.name}'s password? They will be signed out.`)) return;
    try {
        const r = await api('POST', `/api/admin/users/${u.id}/password`);
        showSecret({ title: `New password for ${u.name}`, hint: `Username: ${r.username}. This password is shown once.`, secret: r.password });
        await load();
    } catch (err) { toast(err.message, true); }
}

async function removePartner(u, drawDone) {
    const warn = drawDone ? `\n\nThe draw has already happened. Removing ${u.name} cancels it and you will need to draw again.` : '';
    if (!confirm(`Remove ${u.name} and their wishlist?${warn}`)) return;
    try {
        await api('DELETE', `/api/admin/users/${u.id}${drawDone ? '?resetDraw=1' : ''}`);
        toast('Removed');
        await load();
    } catch (err) { toast(err.message, true); }
}

async function runDraw(redo) {
    const msg = redo
        ? 'Draw again? Everyone gets a NEW match, so tell people to check again. Anyone who already looked will see a different name.'
        : 'Draw names now? Everyone will be able to see their match when they sign in.';
    if (!confirm(msg)) return;
    try {
        await api('POST', '/api/admin/draw', redo ? { redo: true } : {});
        toast('Names drawn!');
        await load();
    } catch (err) { toast(err.message, true); }
}

async function cancelDraw() {
    if (!confirm('Cancel the draw? Nobody will see a match until you draw again.')) return;
    try { await api('DELETE', '/api/admin/draw'); toast('Draw cancelled'); await load(); } catch (err) { toast(err.message, true); }
}

/* ---------- Rendering ---------- */
function giftList(items, { editable }) {
    if (!items.length) return h('p', { class: 'empty' }, editable ? 'Nothing here yet. Add a few ideas!' : 'They have not added anything yet. Check back soon.');
    return h('ul', { class: 'items' }, items.map(i => h('li', {},
        h('div', { class: 'name' }, i.name),
        (i.price || i.note) ? h('div', { class: 'meta' }, [i.price, i.note].filter(Boolean).join(' · ')) : null,
        i.link ? h('a', { class: 'link', href: i.link, target: '_blank', rel: 'noopener noreferrer' }, 'View link ↗') : null,
        editable ? h('div', { class: 'row-tools' },
            h('button', { class: 'linkbtn', type: 'button', onclick: () => editItemDialog(i) }, 'Edit'),
            h('button', { class: 'linkbtn danger', type: 'button', onclick: () => deleteItem(i) }, 'Delete')
        ) : null
    )));
}

async function deleteItem(item) {
    if (!confirm(`Delete "${item.name}"?`)) return;
    try { await api('DELETE', `/api/items/${item.id}`); toast('Deleted'); await load(); } catch (err) { toast(err.message, true); }
}

const budgetNote = budget => budget ? h('p', { class: 'budget' }, `Gift budget: ${budget}`) : null;

function matchSection(draw, budget) {
    const panel = h('div', { class: 'panel', id: 'match' });
    if (!draw.done) {
        panel.append(h('h3', {}, 'Your match'), h('p', { class: 'empty' }, 'Names have not been drawn yet. Add your wishlist while you wait!'));
    } else if (!draw.recipient) {
        panel.append(h('h3', {}, 'Your match'), h('p', { class: 'empty' }, 'You joined after the draw. Ask the organizer to draw again.'));
    } else {
        const reveal = h('div', { id: 'reveal', hidden: true },
            h('div', { class: 'sub' }, 'You are buying a gift for'),
            h('div', { class: 'reveal-name', id: 'recipient-name' }, draw.recipient.name),
            h('h3', {}, `${draw.recipient.name}'s wishlist`),
            giftList(draw.recipient.items, { editable: false }),
            h('button', { class: 'btn small ghost', id: 'hide-match', type: 'button', onclick: () => toggle(false) }, 'Hide')
        );
        const show = h('div', { id: 'cover' },
            h('p', { class: 'sub' }, 'Your match is ready. Make sure nobody is looking over your shoulder.'),
            h('button', { class: 'btn', id: 'show-match', type: 'button', onclick: () => toggle(true) }, 'Reveal my match')
        );
        const toggle = on => { reveal.hidden = !on; show.hidden = on; };
        panel.append(h('h3', {}, 'Your match'), show, reveal);
    }
    // append() would print a missing budget as the word "null", so only add it when there is one.
    const note = budgetNote(budget);
    if (note) panel.append(note);
    return h('section', {}, panel);
}

function wishlistSection(items) {
    return h('section', {}, h('div', { class: 'panel', id: 'wishlist' },
        h('h3', {}, 'Your wishlist'),
        h('p', { class: 'sub' }, 'Only you can change this. Only the person who drew you can see it.'),
        budgetNote(state.data.budget),
        h('div', { class: 'toolbar' }, h('button', { class: 'btn small', id: 'add-item', type: 'button', onclick: addItemDialog }, '+ Add a gift')),
        giftList(items, { editable: true })
    ));
}

function rulesBlock(admin) {
    return h('div', { class: 'rules', id: 'rules' },
        h('div', { class: 'rules-head' },
            h('strong', {}, "Don't match these two"),
            h('button', { class: 'linkbtn', id: 'add-rule', type: 'button', disabled: admin.users.length < 2, onclick: () => addRuleDialog(admin.users) }, '+ Add a rule')
        ),
        admin.exclusions.length
            ? h('ul', { class: 'rule-list' }, admin.exclusions.map(r => h('li', {},
                `${r.aName} and ${r.bName}`,
                h('button', { class: 'linkbtn danger', type: 'button', onclick: () => removeRule(r) }, 'Remove')
            )))
            : h('p', { class: 'empty' }, 'No rules. Anyone can draw anyone.'),
        admin.drawDone && admin.exclusions.length ? h('p', { class: 'sub' }, 'Rules apply the next time you draw.') : null
    );
}

function adminSection(admin) {
    const people = admin.users.length;
    const missing = admin.drawDone ? admin.users.filter(u => !u.inDraw).length : 0;
    return h('section', {}, h('div', { class: 'panel wide', id: 'admin' },
        h('h3', {}, 'Organizer'),
        h('p', { class: 'sub' }, admin.drawDone
            ? 'Names are drawn. For fairness, even you cannot see who drew whom.'
            : `Add everyone first, then draw. ${people} ${people === 1 ? 'person' : 'people'} so far (need at least 3).`),
        missing ? h('p', { class: 'dlg-error' }, `${missing} ${missing === 1 ? 'person was' : 'people were'} added after the draw and have no match. Draw again to include them.`) : null,
        h('div', { class: 'toolbar' },
            h('button', { class: 'btn small', id: 'add-partner', type: 'button', onclick: addPartnerDialog }, '+ Add a partner'),
            h('button', { class: 'btn small ghost', id: 'set-budget', type: 'button', onclick: () => budgetDialog(admin.budget) }, admin.budget ? `Budget: ${admin.budget}` : 'Set gift budget'),
            admin.drawDone
                ? [h('button', { class: 'btn small ghost', id: 'redo-draw', type: 'button', onclick: () => runDraw(true) }, 'Draw again'),
                   h('button', { class: 'btn small danger', id: 'cancel-draw', type: 'button', onclick: cancelDraw }, 'Cancel draw')]
                : h('button', { class: 'btn small', id: 'run-draw', type: 'button', disabled: people < 3, onclick: () => runDraw(false) }, 'Draw names')
        ),
        rulesBlock(admin),
        h('table', { class: 'table' },
            h('thead', {}, h('tr', {}, ['Name', 'Username', 'Wishlist', 'Status', ''].map(t => h('th', {}, t)))),
            h('tbody', {}, admin.users.map(u => h('tr', { 'data-username': u.username },
                h('td', {}, u.name, u.isAdmin ? h('span', { class: 'badge' }, ' organizer') : null),
                h('td', {}, u.username),
                h('td', {}, `${u.itemCount} ${u.itemCount === 1 ? 'gift' : 'gifts'}`),
                h('td', {}, u.mustChange ? h('span', { class: 'badge warn' }, 'hasn’t signed in yet') : h('span', { class: 'badge' }, 'active')),
                h('td', { class: 'actions' }, u.isAdmin ? null : [
                    h('button', { class: 'linkbtn', type: 'button', onclick: () => resetPassword(u) }, 'Reset password'),
                    h('button', { class: 'linkbtn danger', type: 'button', onclick: () => removePartner(u, admin.drawDone) }, 'Remove')
                ])
            )))
        )
    ));
}

function render() {
    const { user, items, draw, budget } = state.data;
    $('me').textContent = `Signed in as ${user.name}`;
    for (const id of ['me', 'change-pw', 'logout']) $(id).hidden = false;
    $('change-pw').hidden = user.mustChange;

    const app = $('app');
    if (user.mustChange) {
        $('hero-sub').textContent = 'One quick thing before you start.';
        app.replaceChildren(h('section', {}, h('div', { class: 'panel' },
            h('h3', {}, 'Choose your own password'),
            h('p', { class: 'sub' }, 'Your organizer gave you a temporary one. Pick a password only you know.'),
            h('button', { class: 'btn', id: 'open-change', type: 'button', onclick: () => changePasswordDialog(true) }, 'Choose a password')
        )));
        changePasswordDialog(true);
        return;
    }
    $('hero-sub').textContent = `Hi ${user.name}! Here's your match and your wishlist.`;
    app.replaceChildren(matchSection(draw, budget), wishlistSection(items), ...(state.admin ? [adminSection(state.admin)] : []));
}

async function load() {
    state.data = await api('GET', '/api/state');
    state.admin = state.data.user.isAdmin && !state.data.user.mustChange ? await api('GET', '/api/admin/users') : null;
    // Keep the match revealed (or hidden) as the person left it when the page redraws.
    const wasShown = $('reveal') && !$('reveal').hidden;
    render();
    if (wasShown && $('show-match')) $('show-match').click();
}

$('logout').addEventListener('click', async () => {
    await fetch('/api/logout', { method: 'POST' });
    location.href = '/login';
});
$('change-pw').addEventListener('click', () => changePasswordDialog(false));

load().catch(err => { if (err.message !== 'Signed out') toast(err.message, true); });
