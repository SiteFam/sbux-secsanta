// Counts down to midnight on December 25 in the viewer's own time zone, written as a sentence:
// "Christmas is in 32 days, 14 hours, 29 minutes and 45 seconds." Leading zeros are left off
// ("Christmas is in 1 minute and 5 seconds."). On Christmas Day it says "Merry Christmas!";
// from December 26 it counts to next year's.
(() => {
    const box = document.getElementById('countdown');
    if (!box) return;
    const UNITS = [['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]];

    function tick() {
        const now = new Date();
        if (now.getMonth() === 11 && now.getDate() === 25) {
            box.textContent = 'Merry Christmas!';
            return;
        }
        let target = new Date(now.getFullYear(), 11, 25);
        if (now >= target) target = new Date(now.getFullYear() + 1, 11, 25);
        let left = Math.max(0, Math.floor((target - now) / 1000));
        const parts = UNITS.map(([name, size]) => {
            const n = Math.floor(left / size);
            left -= n * size;
            return [n, name];
        });
        while (parts.length > 1 && parts[0][0] === 0) parts.shift();

        const nodes = ['Christmas is in '];
        parts.forEach(([n, name], i) => {
            if (i > 0) nodes.push(i === parts.length - 1 ? ' and ' : ', ');
            const num = document.createElement('b');
            num.textContent = n;
            nodes.push(num, `\u00A0${name}${n === 1 ? '' : 's'}`); // keeps "29 minutes" on one line
        });
        nodes.push('.');
        box.replaceChildren(...nodes);
    }

    tick();
    // Line the ticks up with the start of each second so the seconds never skip.
    setTimeout(() => { tick(); setInterval(tick, 1000); }, 1000 - (Date.now() % 1000));
})();
