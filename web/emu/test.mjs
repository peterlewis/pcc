// Runs every suite of the emulator, each in a process of its own and as many at once as there are processors.
//   npm run test:emulator          all of them
//   node emu/test.mjs menu zone    those with one of these words in their name
// They test the compiled firmware (npm run build). A suite passes when it ends by itself, in time, with exit code 0.
// Exit code 77 says that this firmware has nothing the suite could test. The firmware of this repository has it all.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const emu = dirname(fileURLToPath(import.meta.url)), LIMIT = 60;                       // seconds
const words = process.argv.slice(2);
const suites = ['phase1', 'phase1/conform', 'dateboard']
  .flatMap((dir) => readdirSync(join(emu, dir)).map((file) => join(dir, file)))
  .filter((file) => /_check\.(mjs|sh)$|\/(phase2_smoke|adev_ref|hw_anchor|run)\.mjs$/.test(file))
  .filter((file) => !words.length || words.some((word) => file.includes(word)));

const run = (suite) => new Promise((done) => {
  const began = Date.now(), out = [];
  const child = spawn(suite.endsWith('.sh') ? 'bash' : process.execPath, [basename(suite)],
    { cwd: join(emu, dirname(suite)), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });      // detached: it can be ended with its children
  const late = setTimeout(() => { out.push(`\ndid not end within ${LIMIT} s\n`); process.kill(-child.pid, 'SIGKILL'); }, LIMIT * 1000);
  child.stdout.on('data', (text) => out.push(text));
  child.stderr.on('data', (text) => out.push(text));
  child.on('error', (error) => out.push(String(error)));
  child.on('close', (code) => {
    clearTimeout(late);
    console.log(`${code === 0 ? 'pass' : 'FAIL'}  ${((Date.now() - began) / 1000).toFixed(1).padStart(4)} s  ${suite}`);
    if (code !== 0) console.log(out.join('').replace(/^/gm, '      '));
    done({ suite, ok: code === 0 });
  });
});

if (!existsSync(join(emu, 'clock-fw.mjs'))) {
  console.error('There is no compiled firmware yet: npm run build');
  process.exitCode = 1;
} else {
  const waiting = [...suites], results = [];
  await Promise.all(Array.from({ length: availableParallelism() }, async () => { while (waiting.length) results.push(await run(waiting.shift())); }));
  const failed = results.filter((r) => !r.ok).map((r) => r.suite);
  console.log(failed.length ? `\n${failed.length} of ${results.length} suites failed: ${failed.join(', ')}` : `\n${results.length} suites passed`);
  process.exitCode = failed.length || !results.length ? 1 : 0;
}
