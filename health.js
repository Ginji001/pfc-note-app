'use strict';
/* ヘルスケアの書き出しファイル（export.zip / export.xml）から、食事と体重を取り込む
   あすけんはヘルスケアへ「摂取カロリー・たんぱく質・脂質・炭水化物・体重」を書き込むので、
   それを日付・食事ごとにまとめて PFCノートの記録にする。ファイルは端末の中だけで読む。 */
const HK = {
  HKQuantityTypeIdentifierDietaryEnergyConsumed: 'kcal',
  HKQuantityTypeIdentifierDietaryProtein: 'prot',
  HKQuantityTypeIdentifierDietaryFatTotal: 'fat',
  HKQuantityTypeIdentifierDietaryCarbohydrates: 'cho',
  HKQuantityTypeIdentifierDietaryFiber: 'fib',
  HKQuantityTypeIdentifierDietarySodium: 'na',
  HKQuantityTypeIdentifierBodyMass: 'weight',
};
const REC_RE = /<Record\b[^>]*>/g;
const attr = (tag, name) => { const m = tag.match(new RegExp('\\s' + name + '="([^"]*)"')); return m ? m[1] : null; };
const unesc = s => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");

// "2026-11-30 12:34:56 +0900" → 日付と時刻（記録された端末の現地時刻のまま）
function mealOf(hhmm) {
  const h = +hhmm.slice(0, 2) + (+hhmm.slice(3, 5)) / 60;
  if (h >= 4 && h < 10.5) return 'breakfast';
  if (h >= 10.5 && h < 15) return 'lunch';
  if (h >= 17 || h < 4) return 'dinner';
  return 'snack';
}

function makeCollector() {
  const sources = {}; // name -> {count, days:Set}
  const food = {};    // source -> date -> meal -> {kcal..}
  const weight = {};  // source -> date -> {t, kg}
  function onTag(tag) {
    const type = attr(tag, 'type');
    const key = HK[type];
    if (!key) return;
    const src = unesc(attr(tag, 'sourceName') || '不明');
    const start = attr(tag, 'startDate') || '';
    let v = parseFloat(attr(tag, 'value'));
    if (!start || isNaN(v)) return;
    const date = start.slice(0, 10), time = start.slice(11, 16);
    const unit = attr(tag, 'unit') || '';
    const s = sources[src] || (sources[src] = { food: 0, weight: 0, days: new Set() });
    if (key === 'weight') {
      if (unit === 'lb') v *= 0.45359237;
      const w = (weight[src] = weight[src] || {});
      if (!w[date] || w[date].t < time) w[date] = { t: time, kg: Math.round(v * 10) / 10 };
      s.weight++;
      return;
    }
    if (key === 'kcal' && unit === 'kJ') v /= 4.184;
    if (unit === 'mg') v /= 1000;
    const d = ((food[src] = food[src] || {})[date] = food[src][date] || {});
    const m = (d[mealOf(time)] = d[mealOf(time)] || { kcal: 0, prot: 0, fat: 0, cho: 0, fib: 0, na: 0 });
    m[key] += v;
    s.food++; s.days.add(date);
  }
  return { sources, food, weight, onTag };
}

function scanText(col, state, text) {
  const buf = state.rest + text;
  const cut = buf.lastIndexOf('>') + 1;
  const part = buf.slice(0, cut);
  state.rest = buf.slice(cut);
  if (state.rest.length > 1e6) state.rest = state.rest.slice(-4096);
  REC_RE.lastIndex = 0;
  let m;
  while ((m = REC_RE.exec(part))) col.onTag(m[0]);
}

function loadFflate() {
  if (window.fflate) return Promise.resolve(window.fflate);
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'vendor/fflate.js';
    s.onload = () => res(window.fflate);
    s.onerror = () => rej(new Error('fflate'));
    document.head.appendChild(s);
  });
}

// file: File（export.zip または export.xml）。onProgress(0..1)
async function readHealthExport(file, onProgress) {
  const col = makeCollector();
  const state = { rest: '' };
  const dec = new TextDecoder();
  const isZip = /\.zip$/i.test(file.name) || file.type.includes('zip');
  const reader = file.stream().getReader();
  let done = 0, found = false;
  if (!isZip) {
    found = true;
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      done += r.value.length; onProgress && onProgress(done / file.size);
      scanText(col, state, dec.decode(r.value, { stream: true }));
    }
  } else {
    const fflate = await loadFflate();
    let fail = null;
    const uz = new fflate.Unzip(f => {
      if (!/(^|\/)export\.xml$/.test(f.name)) return;
      found = true;
      const d2 = new TextDecoder();
      f.ondata = (err, chunk) => { if (err) { fail = err; return; } scanText(col, state, d2.decode(chunk, { stream: true })); };
      f.start();
    });
    uz.register(fflate.UnzipInflate);
    for (;;) {
      const r = await reader.read();
      if (r.done) { uz.push(new Uint8Array(0), true); break; }
      done += r.value.length; onProgress && onProgress(done / file.size);
      uz.push(r.value);
      if (fail) throw fail;
      await new Promise(z => setTimeout(z, 0)); // 画面を固めない
    }
  }
  if (!found) throw new Error('export.xml が見つかりません');
  return col;
}
window.PFCHealth = { readHealthExport, mealOf };
