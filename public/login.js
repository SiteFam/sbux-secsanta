const form = document.getElementById('login-form');
const error = document.getElementById('error');
const submit = document.getElementById('submit');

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
        location.href = '/';
    } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
        form.password.value = '';
        form.password.focus();
    } finally {
        submit.disabled = false;
    }
});
