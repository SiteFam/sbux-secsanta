const form = document.getElementById('login-form');
const error = document.getElementById('error');
const submit = document.getElementById('submit');

// Where to go after signing in. A temporary password has to be replaced first, which happens on the
// Secret Santa page. Otherwise go back to the page that sent you here (only if it is on this site).
function destination(mustChange) {
    if (mustChange) return '/secret-santa/';
    const next = new URLSearchParams(location.search).get('next');
    if (next) {
        try {
            const u = new URL(next, location.origin);
            if (u.origin === location.origin) return u.pathname + u.search + u.hash;
        } catch { /* not a usable address; fall through to the homepage */ }
    }
    return '/';
}

form.addEventListener('submit', async e => {
    e.preventDefault();
    error.hidden = true;
    submit.disabled = true;
    try {
        const res = await fetch('/api/login', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ username: form.username.value, password: form.password.value })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Sign in failed (${res.status})`);
        location.href = destination(data.mustChange);
    } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
        form.password.value = '';
        form.password.focus();
    } finally {
        submit.disabled = false;
    }
});
