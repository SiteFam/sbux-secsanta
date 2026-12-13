// Runs each test file against its own throwaway local server with a fresh, empty database.
import { spawn, spawnSync } from 'node:child_process';
import { rmSync, mkdirSync } from 'node:fs';

const PORT = 8798;
const files = process.env.ONLY ? [process.env.ONLY] : ['tests/api.test.mjs', 'tests/rules.test.mjs', 'tests/overview.test.mjs', 'tests/gui.test.mjs'];
let failed = false;

async function runOne(file, n) {
    const state = `test-output/state-${n}`;
    rmSync(state, { recursive: true, force: true });
    mkdirSync(state, { recursive: true });

    const mig = spawnSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', state], { encoding: 'utf8' });
    if (mig.status !== 0) throw new Error(`migrate failed\n${mig.stdout}${mig.stderr}`);

    if (await fetch(`http://localhost:${PORT}/`).then(() => true, () => false)) {
        throw new Error(`Port ${PORT} is already in use; stop that server first.`);
    }
    const server = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--persist-to', state,
        '--var', 'ADMIN_USERNAME:organizer', '--var', 'ADMIN_PASSWORD:first-time-secret',
        '--test-scheduled'], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let log = '';
    server.stdout.on('data', d => { log += d; });
    server.stderr.on('data', d => { log += d; });
    // wrangler spawns workerd as a child, so signal the whole process group.
    const stop = () => { try { process.kill(-server.pid, 'SIGKILL'); } catch { /* already gone */ } };
    process.on('exit', stop);

    try {
        const deadline = Date.now() + 90e3;
        for (;;) {
            try { if ((await fetch(`http://localhost:${PORT}/api/state`)).status === 401) break; } catch { /* not up yet */ }
            if (Date.now() > deadline) throw new Error(`Server did not start:\n${log}`);
            await new Promise(r => setTimeout(r, 500));
        }
        const test = spawnSync('node', ['--test', '--test-reporter=spec', file], { stdio: 'inherit', env: { ...process.env, BASE: `http://localhost:${PORT}`, STATE: state } });
        if (test.status !== 0) failed = true;
    } finally {
        stop();
        await new Promise(r => setTimeout(r, 1000)); // let the port free up
    }
}

rmSync('test-output', { recursive: true, force: true });
for (const [n, file] of files.entries()) await runOne(file, n);
process.exit(failed ? 1 : 0);
