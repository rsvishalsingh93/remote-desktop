// node run.mjs <msedge|chrome> <quick|big>
import {chromium} from 'playwright';
import {execFileSync} from 'node:child_process';
import {mkdirSync, statSync, rmSync} from 'node:fs';
import {resolve} from 'node:path';
import os from 'node:os';

const [browser, set] = process.argv.slice(2), SITE = 'https://iloveaudiovideo.com';
const MB = 1e6, sleep = ms => new Promise(r => setTimeout(r, ms)), rnd = (a, b) => a + Math.random() * (b - a);
mkdirSync('shots', {recursive: true});
const ff = (...a) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...a], {stdio: 'inherit'});
const probe = f => execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size:stream=codec_name,width,height', '-of', 'compact=nk=1:p=0', f]).toString().trim().replace(/\s+/g, ' ');
const picture = ['-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30,noise=alls=22:allf=t', '-f', 'lavfi', '-i', 'sine=440:r=48000'];
// A short clip repeated without re-encoding: a big file in seconds.
function video(name, seconds, clip, ...codec) {
  ff(...picture, '-t', String(clip), '-pix_fmt', 'yuv420p', ...codec, '-c:a', 'aac', '-ac', '2', '-b:a', '128k', 'clip-' + name);
  ff('-stream_loop', String(Math.ceil(seconds / clip) - 1), '-i', 'clip-' + name, '-c', 'copy', ...(codec.includes('libx265') ? ['-tag:v', 'hvc1'] : []), name);
  console.log(`made ${name}: ${(statSync(name).size / MB).toFixed(0)} MB | ${probe(name)}`);
  return resolve(name);
}
const hevc = (name, seconds, rate) => video(name, seconds, 20, '-c:v', 'libx265', '-preset', 'ultrafast', '-b:v', rate, '-maxrate', rate, '-bufsize', '24M', '-x265-params', 'log-level=error', '-tag:v', 'hvc1');
const h264 = (name, seconds, rate) => video(name, seconds, 20, '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', rate, '-maxrate', rate, '-bufsize', '4M');

let at = {x: 300, y: 300};
async function click(page, sel) {
  const el = page.locator(sel).first(); await el.scrollIntoViewIfNeeded(); await sleep(rnd(300, 800));
  const b = await el.boundingBox(), to = {x: b.x + b.width * rnd(.3, .7), y: b.y + b.height * rnd(.3, .7)}, mid = {x: (at.x + to.x) / 2 + rnd(-90, 90), y: (at.y + to.y) / 2 + rnd(-60, 60)}, n = 24;
  for (let i = 1; i <= n; i++) { const t = i / n, u = 1 - t; await page.mouse.move(u * u * at.x + 2 * u * t * mid.x + t * t * to.x, u * u * at.y + 2 * u * t * mid.y + t * t * to.y); await sleep(rnd(8, 24)); }
  at = to; await sleep(rnd(120, 350)); await page.mouse.down(); await sleep(rnd(50, 120)); await page.mouse.up();
}
const stored = page => page.evaluate(async () => { const out = [], walk = async d => { for await (const h of d.values()) { if (h.kind === 'directory') await walk(h); else out.push([h.name, (await h.getFile()).size]); } }; await walk(await navigator.storage.getDirectory()); return out; });
const text = (page, sel) => page.evaluate(s => { const e = document.querySelector(s); return e && e.offsetParent ? e.innerText.replace(/\s+/g, ' ').trim() : ''; }, sel);
const look = page => page.evaluate(() => { const v = window.__vt, i = v?.info; return {state: v?.state, error: v?.error, route: v?.result?.route, bytes: v?.result?.bytes, codec: i?.video?.codec, canDecode: i?.video?.canDecode, startOff: document.querySelector('#v-go')?.disabled}; });

console.log(`machine: ${os.cpus().length} x ${os.cpus()[0].model}, ${(os.totalmem() / 1e9).toFixed(0)} GB, Windows ${os.release()}`);
const ctx = await chromium.launchPersistentContext(resolve('profile'), {channel: browser, headless: false, viewport: {width: 1200, height: 900}, acceptDownloads: true});
console.log('browser:', browser, ctx.browser()?.version() ?? '');
const results = [];
async function open(path, file) {
  const page = await ctx.newPage(), logs = []; at = {x: 300, y: 300};
  page.on('pageerror', e => logs.push('pageerror ' + e.message)); page.on('console', m => m.type() === 'error' && logs.push(m.text().slice(0, 200)));
  await page.goto(`${SITE}${path}?notrack=1`, {waitUntil: 'load'});
  await page.setInputFiles('#v-input', file);
  await page.waitForFunction(() => document.querySelector('#v-file')?.offsetParent || document.querySelector('#v-error')?.offsetParent, null, {timeout: 120000});
  await sleep(4000);
  console.log('  ua', (await page.evaluate(() => navigator.userAgent)).split(' ').slice(-2).join(' '), '|', JSON.stringify(await look(page)));
  console.log('  page says:', (await text(page, '#v-opts')).slice(0, 500), '| message:', await text(page, '#v-error'));
  return {page, logs};
}
async function finish(page, limitMin) {
  const t = Date.now(); let last = 0;
  for (;;) {
    const s = await look(page);
    if (s.state === 'done' || s.state === 'error') return {...s, seconds: Math.round((Date.now() - t) / 1000)};
    if (Date.now() - last > 60000) { last = Date.now(); console.log('   ', Math.round((Date.now() - t) / 1000) + 's', await text(page, '#v-status'), JSON.stringify((await stored(page)).map(x => (x[1] / MB).toFixed(0) + ' MB'))); }
    if (Date.now() - t > limitMin * 60000) return {...s, state: 'too long', seconds: Math.round((Date.now() - t) / 1000)};
    await sleep(1000);
  }
}
async function job(name, path, file, {limit = 20} = {}) {
  console.log(`\n== ${name} (${path})`); const r = {name, ok: false}; results.push(r);
  let page, logs;
  try {
    ({page, logs} = await open(path, file));
    if ((await look(page)).startOff) throw new Error('Start is off');
    await click(page, '#v-go');
    const end = await finish(page, limit); Object.assign(r, end);
    await page.screenshot({path: `shots/${name}.png`});
    if (end.state !== 'done') throw new Error(`${end.state} ${end.error || ''} ${await text(page, '#v-error')}`);
    console.log('  result:', await text(page, '#v-out'), await text(page, '#v-stats'));
    const wait = page.waitForEvent('download', {timeout: 600000}); await click(page, '#v-download');
    const d = await wait; await d.saveAs('out.mp4');
    const size = statSync('out.mp4').size, len = +execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', 'out.mp4']);
    const want = +execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
    for (const from of [0, len / 2, Math.max(0, len - 12)]) execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-ss', String(from), '-i', 'out.mp4', '-t', '10', '-f', 'null', '-'], {stdio: 'pipe'});
    r.saved = `${(statSync(file).size / MB).toFixed(0)} -> ${(size / MB).toFixed(0)} MB`; r.length = `${want.toFixed(1)} -> ${len.toFixed(1)} s`;
    r.ok = size === end.bytes && Math.abs(len - want) < 1.5;
    console.log('  saved file:', probe('out.mp4'), '| plays at start, middle and end');
  } catch (e) { r.why = String(e.message).slice(0, 400); await page?.screenshot({path: `shots/${name}-fail.png`}).catch(() => {}); }
  if (logs?.length) console.log('  console:', logs.slice(0, 5));
  rmSync('out.mp4', {force: true}); await page?.close();
}
async function stopMidway(file) {
  const r = {name: 'stop-midway', ok: false}; results.push(r); console.log('\n== stop midway, then run again (/hevc-to-mp4/)'); let page;
  try {
    ({page} = await open('/hevc-to-mp4/', file)); await click(page, '#v-go');
    for (let i = 0; i < 90 && !(await stored(page)).some(f => f[1] > MB); i++) await sleep(1000);
    const during = await stored(page); await click(page, '#v-cancel'); await sleep(14000);
    const after = await stored(page); console.log('  while running', during, 'after stop', after);
    await click(page, '#v-go'); const end = await finish(page, 20); console.log('  second run', JSON.stringify(end), await stored(page));
    r.ok = during.length > 0 && after.length === 0 && end.state === 'done'; Object.assign(r, end);
  } catch (e) { r.why = String(e.message).slice(0, 300); }
  await page?.close();
}
if (set === 'quick') {
  const small = hevc('phone.mov', 40, '12M'), compact = h264('compact.mp4', 480, '1800k');
  await job('hevc-short', '/hevc-to-mp4/', small);
  await job('es-hevc-short', '/es/hevc-a-mp4/', small);
  await stopMidway(small);
  await job('compact-compress', '/compress-video/', compact, {limit: 40});
} else {
  await job('hevc-over-1GB', '/hevc-to-mp4/', hevc('big-phone.mov', 840, '12M'), {limit: 110});
}
await ctx.close();
console.log('\n=== SUMMARY', browser, set); for (const r of results) console.log(r.ok ? 'PASS' : 'FAIL', JSON.stringify(r));
process.exit(results.every(r => r.ok) ? 0 : 1);
