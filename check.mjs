// Checks the live Ticket Archive Maker page in an ordinary browser window on Windows.
// The browser is started without automation switches. Folder windows and permission questions are answered with key presses.
import { chromium } from 'playwright-core';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const PAGE = 'https://traqxsoftware.com/ticket-archive-maker#test';
const SAMPLE = 'https://traqxsoftware.com/samples/sample-ticket-export.zip';
const browserName = process.argv[2];
const only = process.argv[3]; // sample, own, refused or looks; leave out for all of them
const exe = {
  chrome: ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'],
  msedge: ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'],
}[browserName].find(existsSync);

mkdirSync('out', { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, pass, detail = '') => { if (!pass) failed++; console.log(pass ? 'PASS' : 'FAIL', name, detail); return pass; };

// ---- Windows helpers
const powershell = (script) => {
  writeFileSync('step.ps1', script);
  return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'step.ps1'], { encoding: 'utf8' }).trim();
};
const keys = (k) => powershell(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${k}')`);
let shot = 0;
const picture = (name) => `out/${String(++shot).padStart(2, '0')}-${name}.png`;
const screen = (name) => powershell(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$i = New-Object Drawing.Bitmap $b.Width, $b.Height
[Drawing.Graphics]::FromImage($i).CopyFromScreen(0, 0, 0, 0, $i.Size)
$i.Save("$pwd/${picture(name)}")`);

// ---- Browser
const profile = [`--user-data-dir=${resolve('profile')}`, '--no-first-run', '--no-default-browser-check'];
const launch = (...args) => spawn(exe, [...profile, ...args], { stdio: 'ignore', detached: true }).unref();
launch('--remote-debugging-port=9333', '--window-position=0,0', '--window-size=1000,740', 'about:blank');
let browser;
for (let i = 0; i < 30 && !browser; i++) { await sleep(1000); browser = await chromium.connectOverCDP('http://127.0.0.1:9333').catch(() => null); }
if (!browser) throw new Error('The browser did not start');
const context = browser.contexts()[0];
console.log(browserName, browser.version());
const errors = []; const requests = []; const stopped = []; const answered = [];
context.on('page', (p) => {
  p.on('pageerror', (e) => errors.push(`${p.url()}: ${e}`));
  p.on('console', (m) => { if (m.type() === 'error') errors.push(`${p.url()}: ${m.text()}`); });
  p.on('requestfailed', (r) => stopped.push(`${r.url()} ${r.failure()?.errorText}`));
  p.on('response', (r) => answered.push(r.url()));
  p.on('request', (r) => requests.push(`${r.method()} ${r.url()}`));
});

const openPage = async () => { const p = await context.newPage(); await p.goto(PAGE); await p.bringToFront(); return p; };
const pressSample = async (p) => {
  await p.click('#sample');
  await p.waitForSelector('#start:visible', { timeout: 20000 });
  await p.waitForFunction(() => /130 made-up/.test(document.querySelector('#sample-status').textContent), null, { timeout: 10000 });
};
// Chooses a folder in the real folder window, which leaves the browser's permission question open.
const chooseFolder = async (p, folder, tag) => {
  mkdirSync(folder, { recursive: true });
  await p.click('#start'); await sleep(3000);
  keys(folder); await sleep(800); screen(`${tag}-folder-window`);
  keys('{ENTER}'); await sleep(1500); keys('{ENTER}'); await sleep(3000);
  screen(`${tag}-permission`);
};
const looks = async (p, tag) => {
  for (const width of [375, 1280]) {
    await p.setViewportSize({ width, height: 800 }); await sleep(400);
    const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${tag}: nothing runs off the side at ${width}`, over <= 0, `${over}px`);
    await p.screenshot({ path: picture(`${tag}-${width}`), fullPage: true });
  }
};
const part = async (key, name, run) => {
  if (only && only !== key) return;
  console.log(`\n== ${name}`);
  try { await run(); } catch (e) { screen('error'); check(`${name}: finished`, false, e.message.slice(0, 500)); keys('{ESC}'); }
};

// What the archive should hold: the 100 newest tickets in the sample.
writeFileSync('sample.zip', Buffer.from(await (await fetch(SAMPLE)).arrayBuffer()));
mkdirSync('sample', { recursive: true });
execFileSync('C:/Windows/System32/tar.exe', ['-xf', 'sample.zip', '-C', 'sample']);
const tickets = readFileSync(join('sample', readdirSync('sample')[0]), 'utf8').trim().split('\n').map((l) => JSON.parse(l).ticket);
const newest = tickets.sort((a, b) => b.id - a.id).slice(0, 100);

const save = async (p, tag) => {
  const folder = join(homedir(), 'Documents', `check-${tag}`);
  await chooseFolder(p, folder, tag);
  // Move to the Allow button. Enter alone would press Don't Allow.
  for (let i = 0; i < 3 && !(await p.isVisible('#done')); i++) { keys('{TAB}'); await sleep(300); keys('{ENTER}'); await sleep(3000); }
  await p.waitForSelector('#done:visible', { timeout: 20000 }).catch(() => {});
  screen(`${tag}-finished`);
  if (!check(`${tag}: archive saved`, await p.isVisible('#done'), `${await p.textContent('#headline')} ${await p.textContent('#problem')}`)) return null;
  console.log('  ', (await p.innerText('#totals')).replace(/\s*\n\s*/g, ' | '), '| needs attention:', await p.innerText('#attention'));
  const made = readdirSync(folder);
  check(`${tag}: one new folder, with the name the page gives`, made.length === 1 && made[0] === await p.textContent('#folder'), made.join());
  const dir = join(folder, made[0]);
  const files = readdirSync(dir, { recursive: true });
  console.log('   files:', files.join(', '));
  check(`${tag}: no unfinished files left`, !files.some((f) => /\.crswap$/i.test(f)));
  console.log('   marked as from the internet:', powershell(`Get-ChildItem -Recurse -File '${dir}' | % { $_.Name + '=' + ((Get-Content -LiteralPath $_.FullName -Stream Zone.Identifier -ErrorAction SilentlyContinue) -join ' ') }`).replace(/\r?\n/g, '; '));
  return dir;
};

const readArchive = async (dir, tag) => {
  // Hands the file to the browser, as a double-click does.
  const opened = context.waitForEvent('page', { timeout: 20000 });
  launch(join(dir, 'START-HERE.html'));
  const a = await opened; await a.waitForLoadState(); await a.waitForSelector('.row', { timeout: 15000 }); await sleep(1000);
  screen(`${tag}-archive`);
  check(`${tag}: opened from the folder`, a.url().startsWith('file:') && a.url().endsWith('/START-HERE.html'));
  check(`${tag}: 100 tickets listed`, (await a.textContent('#count')).startsWith('100 of 100'), await a.textContent('#count'));
  const wrong = []; let messages = 0; let hidden = 0;
  for (const t of newest) {
    await a.evaluate((id) => { location.hash = id; }, t.id);
    await a.waitForFunction((id) => document.querySelector('#ticket h2')?.textContent.startsWith(`#${id} `), t.id, { timeout: 10000 });
    const shown = await a.$$eval('#ticket .msg', (ms) => ms.map((m) => [m.querySelector('.badge').textContent, m.classList.contains('private'), m.querySelector('.body').textContent]));
    const want = t.comments.map((c) => [c.public ? 'Public' : 'Private note', !c.public, c.plain_body]);
    if (JSON.stringify(shown) !== JSON.stringify(want)) wrong.push(t.id);
    messages += want.length; hidden += want.filter((c) => c[1]).length;
  }
  check(`${tag}: every message on screen matches the sample, private notes marked`, !wrong.length && hidden > 0, `${messages} messages, ${hidden} private, tickets that differ: ${wrong.join() || 'none'}`);
  const withPrivate = newest.find((t) => t.comments.some((c) => !c.public));
  await a.evaluate((id) => { location.hash = id; }, withPrivate.id); await sleep(800); screen(`${tag}-private-note`);
  await a.fill('#q', String(withPrivate.id)); await sleep(800);
  check(`${tag}: search finds a ticket by number`, await a.locator('.row').first().getAttribute('data-id') === String(withPrivate.id));
  const phrase = withPrivate.comments.find((c) => !c.public).plain_body;
  await a.check('#inside'); await a.fill('#q', phrase); await sleep(2000);
  const expected = newest.filter((t) => t.comments.some((c) => c.plain_body.toLowerCase().includes(phrase.toLowerCase()))).length;
  const found = parseInt(await a.textContent('#count'), 10);
  check(`${tag}: search inside messages`, found >= expected && found > 0, `found ${found}, expected at least ${expected}`);
  await a.close();
};

await part('sample', 'Sample: save, then open the archive', async () => {
  const p = await openPage();
  const rules = (await p.reload()).headers()['content-security-policy'];
  console.log('   security rules:', rules);
  check('the live page sends its security rules', /script-src 'self'/.test(rules ?? ''));
  await sleep(2500); screen('page');
  await pressSample(p);
  const dir = await save(p, 'sample'); if (!dir) return;
  await readArchive(dir, 'sample');
  await p.bringToFront(); await looks(p, 'after-saving'); await p.close();
});

await part('own', 'Own file, chosen in the real file window', async () => {
  const p = await openPage();
  await p.click('#files'); await sleep(3000);
  keys(resolve('sample.zip')); await sleep(500); screen('own-file-window'); keys('{ENTER}');
  await p.waitForSelector('#start:visible', { timeout: 20000 });
  check('own: file chosen', await p.$eval('#files', (e) => e.files[0]?.name) === 'sample.zip');
  const dir = await save(p, 'own'); if (dir) {
    await readArchive(dir, 'own');
    // Lets Windows open it with its default browser, as a double-click in the folder does.
    powershell(`Start-Process explorer.exe -ArgumentList '"${join(dir, 'START-HERE.html')}"'`); await sleep(9000); screen('own-opened-by-windows');
    console.log('   windows open:', powershell("Get-Process | ? { $_.MainWindowTitle } | % { $_.ProcessName + ': ' + $_.MainWindowTitle }").replace(/\r?\n/g, '; '));
  }
  await p.close();
});

await part('refused', 'Saying no to the permission question', async () => {
  const p = await openPage(); await pressSample(p);
  const folder = join(homedir(), 'Documents', 'check-refused');
  await chooseFolder(p, folder, 'refused');
  // chooseFolder leaves the question open. Escape closes it without allowing.
  keys('{ESC}'); await sleep(2000); screen('refused-after');
  const said = await p.textContent('#problem');
  check('refused: the page says nothing was saved and what to do', /Nothing was saved/.test(said), said);
  check('refused: the folder is empty', readdirSync(folder).length === 0);
  check('refused: the button can be pressed again', await p.isEnabled('#start'));
  await looks(p, 'refused'); await p.close();
});

await part('looks', 'Looks after a file is chosen', async () => {
  const p = await openPage(); await pressSample(p); await looks(p, 'file-chosen'); await p.close();
});

await part('looks', 'Looks in a browser that cannot save to a folder, such as a phone', async () => {
  const p = await context.newPage();
  await p.addInitScript(() => { delete window.showDirectoryPicker; });
  await p.goto(PAGE); await sleep(500);
  check('phone: told to use Chrome or Edge on a computer', await p.isVisible('#unsupported'));
  check('phone: sample button hidden', !(await p.isVisible('#sample')));
  await looks(p, 'cannot-save'); await p.close();
});

console.log('\n== The whole visit');
const web = requests.filter((r) => /^\w+ https?:/.test(r));
const outside = [...new Set(web.map((r) => r.split(' ')[1]).filter((u) => !u.startsWith('https://traqxsoftware.com/')))];
// Cloudflare, which hosts the site, adds its own analytics script to the page. The security rules should stop it.
console.log('NOTE scripts added from elsewhere:', outside.join(', ') || 'none', '| stopped:', [...new Set(stopped)].join(', ') || 'none');
check('nothing from another website was loaded', web.length > 0 && outside.every((u) => !answered.includes(u) && stopped.some((x) => x.startsWith(`${u} `) && /csp|BLOCKED/i.test(x))), outside.join());
check('sent nothing', web.every((r) => r.startsWith('GET ')), [...new Set(web)].join('\n     '));
const other = errors.filter((e) => !/static\.cloudflareinsights\.com.*violates the following Content Security Policy/.test(e));
check('no other page errors, and the security rules block nothing the page needs', !other.length, other.join('\n'));
console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
process.exit(failed ? 1 : 0);
