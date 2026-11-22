// Counts down to midnight on December 25 in the viewer's own time zone.
// On Christmas Day itself it says "Merry Christmas!"; from December 26 it counts to next year's.
(() => {
    const box = document.getElementById('countdown');
    if (!box) return;
    const units = ['days', 'hours', 'minutes', 'seconds'].map(name => ({
        num: document.getElementById(`cd-${name}`),
        lbl: document.getElementById(`cd-${name}-label`),
        one: name[0].toUpperCase() + name.slice(1, -1),
        many: name[0].toUpperCase() + name.slice(1)
    }));
    const running = document.getElementById('countdown-running');
    const done = document.getElementById('countdown-done');

    function tick() {
        const now = new Date();
        const year = now.getFullYear();
        const isChristmas = now.getMonth() === 11 && now.getDate() === 25;
        running.hidden = isChristmas;
        done.hidden = !isChristmas;
        if (isChristmas) return;

        let target = new Date(year, 11, 25);
        if (now >= target) target = new Date(year + 1, 11, 25);
        const s = Math.max(0, Math.floor((target - now) / 1000));
        const values = [Math.floor(s / 86400), Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, s % 60];
        units.forEach((u, i) => {
            u.num.textContent = i === 0 ? String(values[i]) : String(values[i]).padStart(2, '0');
            u.lbl.textContent = values[i] === 1 ? u.one : u.many;
        });
        box.setAttribute('aria-label', `${values[0]} ${values[0] === 1 ? 'day' : 'days'} until Christmas`);
    }

    tick();
    // Line the ticks up with the start of each second so the seconds never skip.
    setTimeout(() => { tick(); setInterval(tick, 1000); }, 1000 - (Date.now() % 1000));
})();
