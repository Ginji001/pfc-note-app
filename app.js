'use strict';
/* PFCノート — 端末の中だけで動く食事記録アプリ */
const APP_VERSION = '1.4.1';
const KEY = 'pfcnote.v1';
const MEALS = [
  ['breakfast', '朝食'], ['lunch', '昼食'], ['dinner', '夕食'], ['snack', '間食'],
];
const NUTS = ['kcal', 'prot', 'fat', 'cho', 'fib', 'nacl'];

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r1 = x => Math.round((x || 0) * 10) / 10;
const r0 = x => Math.round(x || 0);

/* ---------- 保存 ---------- */
function defaultState() {
  return {
    v: 1,
    profile: null, // {sex, age, height, weight, activity, goal, p, f, c, customKcal}
    days: {},      // {'YYYY-MM-DD': {breakfast:[item], ...}}
    weights: {},   // {'YYYY-MM-DD': kg}
    myFoods: [],   // {id, name, unit, kcal, prot, fat, cho, fib, nacl}
    recent: [],    // ['s:01088' | 'm:<id>']
    lastAmount: {},// {'s:01088': 150}
  };
}
let S = load();
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && s.v === 1) return Object.assign(defaultState(), s);
  } catch (e) { /* 壊れていたら新しく始める */ }
  return defaultState();
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); }
  catch (e) { toast('保存できませんでした（容量がいっぱいの可能性）'); }
}

/* ---------- 日付 ---------- */
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
let cur = ymd(new Date());
function shiftDay(n) { const d = parseYmd(cur); d.setDate(d.getDate() + n); cur = ymd(d); renderLog(); }
function dateLabel(s) {
  const today = ymd(new Date());
  const d = parseYmd(s);
  const y = new Date(); y.setDate(y.getDate() - 1);
  const w = '日月火水木金土'[d.getDay()];
  const base = `${d.getMonth() + 1}/${d.getDate()}(${w})`;
  if (s === today) return `今日 ${base}`;
  if (s === ymd(y)) return `昨日 ${base}`;
  return (d.getFullYear() !== new Date().getFullYear() ? d.getFullYear() + '/' : '') + base;
}

/* ---------- 目標 ---------- */
// 基礎代謝量：国立健康・栄養研究所の式（Ganpule ら）
function bmr(p) {
  const k = p.sex === 'f' ? 0.9708 : 0.4235;
  return (0.0481 * p.weight + 0.0234 * p.height - 0.0138 * p.age - k) * 1000 / 4.186;
}
function targets() {
  const p = S.profile;
  if (!p) return null;
  const b = bmr(p);
  const tdee = b * p.activity;
  const adj = { lose: -500, keep: 0, gain: 300 }[p.goal] || 0;
  let kcal = p.customKcal ? p.customKcal : Math.max(Math.round(b), tdee + adj);
  kcal = Math.round(kcal / 10) * 10;
  return {
    bmr: b, tdee, kcal,
    prot: kcal * p.p / 100 / 4,
    fat: kcal * p.f / 100 / 9,
    cho: kcal * p.c / 100 / 4,
  };
}

/* ---------- 食品データ ---------- */
let FOODS = null;   // [{no, group, name, kcal, prot, fat, cho, fib, nacl, key}]
let GROUPS = {};
let DATA_META = null;
async function loadFoods() {
  const res = await fetch('data/foods.json');
  const d = await res.json();
  const ix = Object.fromEntries(d.meta.cols.map((c, i) => [c, i]));
  GROUPS = d.groups;
  DATA_META = d.meta;
  FOODS = d.foods.map(r => {
    const full = r[ix.name];
    // 表示用：先頭の＜鳥肉類＞（液状乳類）のような分類は外す
    const o = { no: r[ix.no], group: r[ix.group], name: full.replace(/^(?:[＜<][^＞>]*[＞>]\s*|[（(][^）)]*[）)]\s*)+/, '') || full };
    NUTS.forEach(k => { o[k] = r[ix[k]]; });
    o.key = norm(full);
    return o;
  });
  $('#dataInfo').textContent = `（${d.meta.count}食品・元データ更新 ${d.meta.updated || '不明'}）`;
}
const STD_BY_NO = () => Object.fromEntries(FOODS.map(f => [f.no, f]));
let stdIndex = null;
function stdFood(no) { if (!stdIndex) stdIndex = STD_BY_NO(); return stdIndex[no]; }

/* ---------- 検索 ---------- */
function norm(s) {
  return String(s).normalize('NFKC').toLowerCase()
    .replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[\s()［］\[\]<>＜＞・、。,.\-－ー〜~]/g, '');
}
// ふだんの言い方 → 成分表の書き方（terms はすべて含むもの）
const SYN = [
  [['ごはん', 'ご飯', '白ご飯', '白米', 'ライス'], ['水稲めし']],
  [['玄米ごはん', '玄米ご飯'], ['水稲めし', '玄米']],
  [['たまご', '玉子', '卵', 'ゆでたまご', 'ゆで卵'], ['鶏卵']],
  [['牛乳', 'ミルク'], ['普通牛乳']],
  [['鶏むね', '鶏胸', 'むね肉', '胸肉', '鶏むね肉'], ['にわとり', 'むね']],
  [['鶏もも', 'もも肉', '鶏もも肉'], ['にわとり', 'もも']],
  [['鶏肉', 'とり肉', '鳥肉'], ['にわとり']],
  [['豚肉'], ['ぶた']],
  [['牛肉'], ['うし']],
  [['パスタ', 'スパゲティ', 'スパゲッティ'], ['スパゲッティ']],
  [['納豆'], ['納豆']],
  [['パン'], ['食パン']],
  [['サーモン', '鮭', 'しゃけ'], ['さけ']],
  [['ツナ', 'ツナ缶'], ['まぐろ類', '缶詰']],
  [['カップ麺', 'カップラーメン', 'カップめん'], ['即席カップめん']],
  [['ラーメン'], ['中華めん']],
  [['みそ汁', '味噌汁'], ['みそ汁']],
];
const SYN_MAP = new Map();
SYN.forEach(([words, terms]) => words.forEach(w => {
  const k = norm(w);
  if (!SYN_MAP.has(k)) SYN_MAP.set(k, []);
  SYN_MAP.get(k).push(terms.map(norm));
}));
// よく食べる基本の形を上に出す（精白米ごはん・全卵 生・普通牛乳・納豆・バナナ 生 など）
const POPULAR_LIST = ['01088', '01085', '12004', '12005', '13003', '04046', '07107', '11220', '11219', '11227', '11221',
  '01026', '04032', '04033', '01064', '01039', '13025', '01004', '07148', '07012', '11130', '11129', '10134', '01048', '11123'];
const POPULAR = new Map(POPULAR_LIST.map((no, i) => [no, 100 + POPULAR_LIST.length - i]));
function searchStd(q) {
  const terms = q.split(/\s+/).map(norm).filter(Boolean);
  if (!terms.length) return [];
  // 各語：そのまま、または言い換え（複数語のAND）のどれかに当たればよい
  const alts = terms.map(t => [[t]].concat(SYN_MAP.get(t) || []));
  const out = [];
  for (const f of FOODS) {
    let score = 0, ok = true;
    for (const alt of alts) {
      let best = -1;
      for (const list of alt) {
        let pos = 0, hit = true;
        for (const t of list) { const i = f.key.indexOf(t); if (i < 0) { hit = false; break; } pos += i; }
        if (hit && (best < 0 || pos < best)) best = pos;
      }
      if (best < 0) { ok = false; break; }
      score += best;
    }
    if (!ok) continue;
    score += f.key.length / 30;
    if (POPULAR.has(f.no)) score -= POPULAR.get(f.no);
    if (f.kcal == null) score += 50;
    out.push([score, f]);
  }
  out.sort((a, b) => a[0] - b[0]);
  return out.slice(0, 80).map(x => x[1]);
}

/* ---------- 記録の計算 ---------- */
function dayOf(s) {
  if (!S.days[s]) S.days[s] = { breakfast: [], lunch: [], dinner: [], snack: [] };
  return S.days[s];
}
function makeItem(src, amount) {
  // src: {type:'s', food} or {type:'m', food}
  const it = { t: src.type, id: src.type === 's' ? src.food.no : src.food.id, name: src.food.name, amt: amount };
  const mul = src.type === 's' ? amount / 100 : amount;
  NUTS.forEach(k => {
    const v = src.food[k];
    it[k] = v == null ? null : (k === 'kcal' ? r0(v * mul) : Math.round(v * mul * 100) / 100);
  });
  if (src.type !== 's') it.unit = src.food.unit || '1食';
  return it;
}
function sumItems(items) {
  const s = Object.fromEntries(NUTS.map(k => [k, 0]));
  items.forEach(it => NUTS.forEach(k => { s[k] += it[k] || 0; }));
  return s;
}
function amountText(it) {
  return it.t === 's' ? `${r1(it.amt)}g` : `${it.unit || '1食'} × ${r1(it.amt)}`;
}

/* ---------- 画面：記録 ---------- */
function ring(eaten, target) {
  const R = 52, C = 2 * Math.PI * R;
  const ratio = target ? Math.min(eaten / target, 1) : 0;
  const over = target && eaten > target;
  return `<svg class="ring" viewBox="0 0 128 128" aria-hidden="true">
    <circle class="bg" cx="64" cy="64" r="${R}"/>
    <circle class="fg ${over ? 'over' : ''}" cx="64" cy="64" r="${R}" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - ratio)}" transform="rotate(-90 64 64)"/>
    <text x="64" y="62" class="pct">${target ? r0(eaten / target * 100) : '–'}<tspan class="unit">%</tspan></text>
    <text x="64" y="82" class="lbl">目標比</text></svg>`;
}
// PFC：小さな円で目標に対する割合を見せる
function pfcRing(cls, label, v, t) {
  const R = 26, C = 2 * Math.PI * R;
  const ratio = t ? Math.min(v / t, 1) : 0;
  const over = t && v > t * 1.1;
  return `<div class="pfc-item ${cls}">
    <svg viewBox="0 0 64 64" aria-hidden="true"><circle class="bg" cx="32" cy="32" r="${R}"/>
      <circle class="fg" cx="32" cy="32" r="${R}" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - ratio)}" transform="rotate(-90 32 32)"/>
      <text x="32" y="37">${cls.toUpperCase()}</text></svg>
    <div class="pfc-val ${over ? 'over' : ''}"><b>${r1(v)}</b><span>${t ? ' / ' + r0(t) : ''}g</span></div>
    <div class="pfc-lbl">${label}</div></div>`;
}
const MEAL_ICON = {
  breakfast: '<path d="M4 18h16M7 18a5 5 0 0 1 10 0M12 7V5M5.6 10.6 4.2 9.2M18.4 10.6l1.4-1.4"/>',
  lunch: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4"/>',
  dinner: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/>',
  snack: '<path d="M12 4a8 8 0 1 0 8 8 3 3 0 0 1-3-3 3 3 0 0 1-3-3 2 2 0 0 1-2-2Z"/><circle cx="9" cy="13" r=".8"/><circle cx="13" cy="16" r=".8"/>',
};
const icon = (d) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
function renderLog() {
  $('#dateLabel').textContent = dateLabel(cur);
  $('#datePick').value = cur;
  const day = S.days[cur] || { breakfast: [], lunch: [], dinner: [], snack: [] };
  const all = MEALS.flatMap(([k]) => day[k] || []);
  const sum = sumItems(all);
  const T = targets();
  const remain = T ? T.kcal - sum.kcal : null;
  $('#summary').innerHTML = `
    <div class="hero">${ring(sum.kcal, T && T.kcal)}
      <div class="kcal-info">
        <div class="cap">食べた量</div>
        <div class="big">${r0(sum.kcal)}<span class="u">kcal</span></div>
        ${T ? `<div class="remain ${remain < 0 ? 'over' : ''}">${remain >= 0 ? 'あと <b>' + r0(remain) + '</b> kcal' : '<b>' + r0(-remain) + '</b> kcal オーバー'}</div><div class="goal">目標 ${T.kcal} kcal</div>` : ''}
      </div></div>
    <div class="pfc">
      ${pfcRing('p', 'たんぱく質', sum.prot, T && T.prot)}
      ${pfcRing('f', '脂質', sum.fat, T && T.fat)}
      ${pfcRing('c', '炭水化物', sum.cho, T && T.cho)}
    </div>
    <div class="extra"><span>食物繊維 <b>${r1(sum.fib)}</b>g</span><span>食塩 <b>${r1(sum.nacl)}</b>g</span></div>
    ${T ? '' : '<div class="setup-hint">「設定」で身長・体重などを入れると、目標カロリーとPFCの目安が出ます。</div>'}`;

  $('#meals').innerHTML = MEALS.map(([k, label]) => {
    const items = day[k] || [];
    const s = sumItems(items);
    return `<div class="card meal" data-meal="${k}">
      <div class="meal-head"><h2><span class="mi ${k}">${icon(MEAL_ICON[k])}</span>${label}<span class="sub">${items.length ? r0(s.kcal) + ' kcal' : ''}</span></h2>
        <button class="add-btn" data-add="${k}" aria-label="${label}を追加">＋ 追加</button></div>
      ${items.length ? `<ul class="items">${items.map((it, i) => `
        <li data-edit="${k}:${i}"><span class="nm">${esc(it.name)}<small>${amountText(it)} ・ P${r1(it.prot)} F${r1(it.fat)} C${r1(it.cho)}</small></span>
        <span class="kc">${r0(it.kcal)} kcal</span></li>`).join('')}</ul>`
        : `<button class="copy-link" data-copy="${k}">前日の${label}をコピー</button>`}
    </div>`;
  }).join('');
}

/* ---------- 食品を探す ---------- */
let pickMeal = 'breakfast';
let searchSrc = 'all';
function openSearch(meal) {
  pickMeal = meal;
  $('#searchTitle').textContent = MEALS.find(m => m[0] === meal)[1] + 'に追加';
  $('#searchInput').value = '';
  setSeg(S.recent.length ? 'recent' : 'all');
  $('#searchDlg').showModal();
  setTimeout(() => $('#searchInput').focus(), 50);
}
function setSeg(src) {
  searchSrc = src;
  $$('#searchSeg button').forEach(b => b.classList.toggle('active', b.dataset.src === src));
  renderResults();
}
function resolveKey(key) {
  const [t, id] = [key[0], key.slice(2)];
  if (t === 's') { const f = stdFood(id); return f && { type: 's', food: f }; }
  const f = S.myFoods.find(m => m.id === id);
  return f && { type: 'm', food: f };
}
function resultRow(src) {
  const f = src.food;
  const key = (src.type === 's' ? 's:' : 'm:') + (src.type === 's' ? f.no : f.id);
  const sub = src.type === 's' ? `${GROUPS[f.group] || ''} ・ 100gあたり` : `マイ食品 ・ ${esc(f.unit || '1食')}あたり`;
  const kc = f.kcal == null ? '—' : r0(f.kcal) + ' kcal';
  return `<li data-pick="${esc(key)}"><span class="nm">${esc(f.name)}<small>${sub}</small></span><span class="kc">${kc}</span></li>`;
}
function renderResults() {
  const q = $('#searchInput').value.trim();
  let rows = [];
  if (!FOODS) { $('#results').innerHTML = '<li class="empty">食品データを読み込み中…</li>'; return; }
  const myMatch = f => !q || q.split(/\s+/).every(t => norm(f.name).includes(norm(t)));
  if (searchSrc === 'recent') {
    rows = S.recent.map(resolveKey).filter(Boolean).filter(s => myMatch(s.food));
  } else if (searchSrc === 'my') {
    rows = S.myFoods.filter(myMatch).map(f => ({ type: 'm', food: f }));
  } else {
    rows = S.myFoods.filter(f => q && myMatch(f)).map(f => ({ type: 'm', food: f }))
      .concat(searchStd(q).map(f => ({ type: 's', food: f })));
  }
  let empty = '';
  if (!rows.length) {
    if (searchSrc === 'recent') empty = 'まだ記録がありません。<br>「すべて」から検索してください。';
    else if (searchSrc === 'my') empty = 'マイ食品はまだありません。<br>「設定」→「マイ食品」から登録できます。';
    else empty = q ? `「${esc(q)}」は見つかりませんでした。<br>ひらがなや別の言い方でも試してください。` : '食品名を入力してください。';
  }
  $('#results').innerHTML = rows.length ? rows.map(resultRow).join('') : `<li class="empty">${empty}</li>`;
}

/* ---------- 量を入力 ---------- */
let amountCtx = null; // {src, meal, editIndex}
function openAmount(src, meal, editIndex = null, amount = null) {
  amountCtx = { src, meal, editIndex };
  const key = (src.type === 's' ? 's:' + src.food.no : 'm:' + src.food.id);
  const def = amount != null ? amount : (S.lastAmount[key] || (src.type === 's' ? 100 : 1));
  $('#amountName').textContent = src.food.name;
  $('#amountUnit').textContent = src.type === 's' ? 'g' : `× ${src.food.unit || '1食'}`;
  $('#amountInput').value = def;
  $('#amountInput').step = src.type === 's' ? '1' : '0.5';
  const chips = src.type === 's' ? [50, 100, 150, 200, 300] : [0.5, 1, 1.5, 2];
  $('#amountChips').innerHTML = chips.map(v => `<button type="button" data-v="${v}">${src.type === 's' ? v + 'g' : '×' + v}</button>`).join('');
  $('#amountOk').textContent = editIndex == null ? '追加' : '変更';
  $('#amountDelete').hidden = editIndex == null;
  updatePreview();
  $('#amountDlg').showModal();
}
function updatePreview() {
  const a = parseFloat($('#amountInput').value);
  if (!amountCtx || !(a > 0)) { $('#amountPreview').innerHTML = '量を入力してください'; return; }
  const it = makeItem(amountCtx.src, a);
  $('#amountPreview').innerHTML = `<b>${r0(it.kcal)} kcal</b>　P ${r1(it.prot)}g ・ F ${r1(it.fat)}g ・ C ${r1(it.cho)}g` +
    (it.kcal == null ? '<br><span class="small">※この食品はエネルギーの値がありません</span>' : '');
}
function commitAmount() {
  const a = parseFloat($('#amountInput').value);
  if (!(a > 0)) { toast('量を入力してください'); return; }
  const { src, meal, editIndex } = amountCtx;
  const it = makeItem(src, a);
  const day = dayOf(cur);
  if (editIndex == null) day[meal].push(it); else day[meal][editIndex] = it;
  const key = (src.type === 's' ? 's:' + src.food.no : 'm:' + src.food.id);
  if (src.type === 's' || src.type === 'm') {
    S.lastAmount[key] = a;
    S.recent = [key].concat(S.recent.filter(k => k !== key)).slice(0, 40);
  }
  save();
  $('#amountDlg').close();
  if ($('#searchDlg').open) $('#searchDlg').close();
  renderLog();
  toast(editIndex == null ? '追加しました' : '変更しました');
}
function editItem(meal, i) {
  const it = dayOf(cur)[meal][i];
  let src = it.t === 's' ? (stdFood(it.id) && { type: 's', food: stdFood(it.id) }) : resolveKey('m:' + it.id);
  if (!src) {
    // マイ食品を消した後など：記録の値から作り直す
    const per = it.t === 's' ? 100 / it.amt : 1 / it.amt;
    const food = { id: it.id, no: it.id, name: it.name, unit: it.unit };
    NUTS.forEach(k => { food[k] = it[k] == null ? null : it[k] * per; });
    src = { type: it.t, food };
  }
  openAmount(src, meal, i, it.amt);
}

/* ---------- 体重 ---------- */
function renderWeight() {
  const ent = Object.entries(S.weights).sort((a, b) => a[0] < b[0] ? -1 : 1);
  const last = ent[ent.length - 1];
  $('#weightInput').value = S.weights[ymd(new Date())] || (last ? last[1] : (S.profile ? S.profile.weight : ''));
  const p = S.profile;
  $('#weightNote').textContent = last && p ? `BMI ${r1(last[1] / ((p.height / 100) ** 2))}（最新 ${last[1]}kg・身長${p.height}cm）` : '';
  $('#weightList').innerHTML = ent.length ? ent.slice().reverse().slice(0, 60).map(([d, w]) =>
    `<li><span>${dateLabel(d)}</span><span>${w} kg <button data-delw="${d}">削除</button></span></li>`).join('')
    : '<li class="muted">まだ記録がありません</li>';
  const pts = ent.slice(-30);
  if (pts.length < 2) { $('#weightChart').innerHTML = '<p class="muted small">2日分以上記録するとグラフが出ます。</p>'; return; }
  const W = 320, H = 160, L = 34, R = 8, Tp = 10, B = 22;
  const ws = pts.map(x => x[1]);
  let mn = Math.min(...ws), mx = Math.max(...ws);
  if (mx - mn < 2) { const m = (mx + mn) / 2; mn = m - 1; mx = m + 1; }
  const t0 = parseYmd(pts[0][0]).getTime(), t1 = parseYmd(pts[pts.length - 1][0]).getTime();
  const X = d => L + (W - L - R) * (t1 === t0 ? 0.5 : (parseYmd(d).getTime() - t0) / (t1 - t0));
  const Y = w => Tp + (H - Tp - B) * (1 - (w - mn) / (mx - mn));
  const path = pts.map(([d, w], i) => `${i ? 'L' : 'M'}${X(d).toFixed(1)},${Y(w).toFixed(1)}`).join('');
  const lab = d => { const x = parseYmd(d); return `${x.getMonth() + 1}/${x.getDate()}`; };
  $('#weightChart').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="体重の推移">
    <line class="ax" x1="${L}" y1="${Y(mx)}" x2="${W - R}" y2="${Y(mx)}"/><line class="ax" x1="${L}" y1="${Y(mn)}" x2="${W - R}" y2="${Y(mn)}"/>
    <text x="2" y="${Y(mx) + 4}">${r1(mx)}</text><text x="2" y="${Y(mn) + 4}">${r1(mn)}</text>
    <path class="ln" d="${path}"/>${pts.map(([d, w]) => `<circle class="pt" cx="${X(d).toFixed(1)}" cy="${Y(w).toFixed(1)}" r="3"/>`).join('')}
    <text x="${L}" y="${H - 4}">${lab(pts[0][0])}</text><text x="${W - R}" y="${H - 4}" text-anchor="end">${lab(pts[pts.length - 1][0])}</text></svg>`;
}

/* ---------- 設定 ---------- */
function renderSettings() {
  const f = $('#profileForm');
  const p = S.profile || { sex: 'm', age: '', height: '', weight: '', activity: 1.75, goal: 'keep', p: 20, f: 25, c: 55, customKcal: '' };
  ['sex', 'age', 'height', 'weight', 'goal', 'p', 'f', 'c'].forEach(k => { f.elements[k].value = p[k]; });
  f.elements.activity.value = String(p.activity);
  f.elements.customKcal.value = p.customKcal || '';
  const T = targets();
  $('#targetInfo').innerHTML = T ? `
    基礎代謝 ${r0(T.bmr)} kcal ・ 1日の消費の目安 ${r0(T.tdee)} kcal<br>
    目標 <b>${T.kcal} kcal</b>（P ${r0(T.prot)}g ・ F ${r0(T.fat)}g ・ C ${r0(T.cho)}g）` : '入力して「保存」を押すと目標が出ます。';
  $('#myFoodList').innerHTML = S.myFoods.length ? S.myFoods.map(m =>
    `<li><span>${esc(m.name)}<br><small class="muted">${esc(m.unit || '1食')} ${r0(m.kcal)}kcal ・ P${r1(m.prot)} F${r1(m.fat)} C${r1(m.cho)}</small></span><button data-editmy="${esc(m.id)}">編集</button></li>`).join('')
    : '<li class="muted">まだありません</li>';
}
function saveProfile(e) {
  e.preventDefault();
  const f = e.target.elements;
  const n = k => parseFloat(f[k].value);
  const p = { sex: f.sex.value, age: n('age'), height: n('height'), weight: n('weight'), activity: n('activity'), goal: f.goal.value, p: n('p'), f: n('f'), c: n('c'), customKcal: n('customKcal') || null };
  if ([p.p, p.f, p.c].some(x => !(x >= 0)) || p.p + p.f + p.c !== 100) { toast('PFCの合計を100%にしてください'); return; }
  S.profile = p;
  if (!S.weights[ymd(new Date())]) S.weights[ymd(new Date())] = p.weight;
  save(); renderSettings(); renderLog(); toast('保存しました');
}
let editingMy = null;
function openMyFood(id = null) {
  editingMy = id;
  const f = $('#myFoodForm');
  f.reset();
  const m = id && S.myFoods.find(x => x.id === id);
  if (m) ['name', 'unit', ...NUTS].forEach(k => { f.elements[k].value = m[k] == null ? '' : m[k]; });
  $('#myFoodDelete').hidden = !m;
  $('#myFoodDlg').showModal();
}
function saveMyFood(e) {
  e.preventDefault();
  const f = e.target.elements;
  const m = { id: editingMy || Date.now().toString(36), name: f.name.value.trim(), unit: f.unit.value.trim() || '1食' };
  NUTS.forEach(k => { const v = parseFloat(f[k].value); m[k] = isNaN(v) ? null : v; });
  const i = S.myFoods.findIndex(x => x.id === m.id);
  if (i >= 0) S.myFoods[i] = m; else S.myFoods.unshift(m);
  save(); $('#myFoodDlg').close(); renderSettings();
  if ($('#searchDlg').open) renderResults();
  toast('マイ食品を保存しました');
}

/* ---------- データの書き出し・読み込み ---------- */
function exportData() {
  const blob = new Blob([JSON.stringify(S, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `pfc-note-${ymd(new Date())}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function importData(file) {
  const fr = new FileReader();
  fr.onload = async () => {
    try {
      const d = JSON.parse(fr.result);
      if (!d || d.v !== 1 || typeof d.days !== 'object') throw new Error();
      if (!await ask('今の記録を、読み込んだデータで置き換えます。よろしいですか？')) return;
      S = Object.assign(defaultState(), d);
      save(); renderAll(); toast('読み込みました');
    } catch (e) { toast('PFCノートのデータではないようです'); }
  };
  fr.readAsText(file);
}

/* ---------- 写真から追加 ---------- */
const photoCtx = {
  search: q => searchStd(q),
  food: no => stdFood(no),
  esc, toast,
  add: (src, amt) => { dayOf(cur)[pickMeal].push(makeItem(src, amt)); },
  done: n => {
    save(); $('#photoDlg').close(); if ($('#searchDlg').open) $('#searchDlg').close();
    renderLog(); toast(`${n}品を追加しました`);
  },
};
let photoMode = 'free';
function openPhoto(mode) {
  photoMode = mode;
  $('#photoTitle').textContent = MEALS.find(m => m[0] === pickMeal)[1] + 'に写真から追加';
  $('#photoFile').click();
}

/* ---------- ヘルスケアから取り込み ---------- */
let healthData = null;
async function onHealthFile(file) {
  const st = $('#healthStatus');
  $('#healthResult').innerHTML = '';
  st.textContent = '読み込み中… 0%';
  try {
    healthData = await window.PFCHealth.readHealthExport(file, p => { st.textContent = `読み込み中… ${Math.min(99, Math.floor(p * 100))}%`; });
  } catch (e) {
    st.textContent = 'このファイルは読めませんでした。ヘルスケアから書き出した export.zip（または中の export.xml）を選んでください。';
    return;
  }
  const names = Object.keys(healthData.sources).filter(n => healthData.sources[n].food || healthData.sources[n].weight);
  if (!names.length) { st.textContent = '食事・体重の記録が見つかりませんでした。'; return; }
  names.sort((a, b) => (/あすけん|asken/i.test(b) - /あすけん|asken/i.test(a)) || healthData.sources[b].food - healthData.sources[a].food);
  st.textContent = '読み込みました。取り込む元を選んでください。';
  $('#healthResult').innerHTML = `<ul class="list">${names.map((n, i) => {
    const s = healthData.sources[n];
    const days = [...s.days].sort();
    const range = days.length ? `${days[0]} 〜 ${days[days.length - 1]}（食事 ${days.length}日）` : '';
    return `<li><label class="chk"><input type="checkbox" data-src="${esc(n)}" ${i === 0 && /あすけん|asken/i.test(n) ? 'checked' : ''}>
      <span>${esc(n)}<br><small class="muted">${range}${s.weight ? `${range ? ' ・ ' : ''}体重 ${Object.keys(healthData.weight[n] || {}).length}日` : ''}</small></span></label></li>`;
  }).join('')}</ul>
  <label class="chk"><input type="checkbox" id="hFood" checked><span>食事（カロリー・PFC）</span></label>
  <label class="chk"><input type="checkbox" id="hWeight" checked><span>体重</span></label>
  <button class="primary" id="healthImport">取り込む</button>`;
}
function applyHealth() {
  const srcs = $$('#healthResult [data-src]').filter(c => c.checked).map(c => c.dataset.src);
  if (!srcs.length) { toast('取り込む元を選んでください'); return; }
  let days = 0, wdays = 0;
  const touched = new Set();
  if ($('#hFood').checked) {
    srcs.forEach(src => {
      const label = /あすけん|asken/i.test(src) ? 'あすけん' : src;
      Object.entries(healthData.food[src] || {}).forEach(([date, meals]) => {
        const day = dayOf(date);
        Object.entries(meals).forEach(([meal, v]) => {
          const id = `h:${src}:${date}:${meal}`;
          const it = { t: 'h', id, name: `${label}から取り込み`, amt: 1, unit: '取り込み',
            kcal: Math.round(v.kcal), prot: r1(v.prot), fat: r1(v.fat), cho: r1(v.cho), fib: r1(v.fib), nacl: r1(v.na * 2.54) };
          const i = day[meal].findIndex(x => x.id === id);
          if (i >= 0) day[meal][i] = it; else day[meal].push(it);
        });
        touched.add(date);
      });
    });
    days = touched.size;
  }
  if ($('#hWeight').checked) {
    srcs.forEach(src => Object.entries(healthData.weight[src] || {}).forEach(([date, w]) => {
      if (S.weights[date] == null) { S.weights[date] = w.kg; wdays++; }
    }));
  }
  save(); renderAll();
  $('#healthStatus').textContent = `取り込みました：食事 ${days}日分、体重 ${wdays}日分（同じファイルをもう一度取り込んでも二重にはなりません）`;
  $('#healthResult').innerHTML = '';
  toast('取り込みました');
}

/* ---------- 共通 ---------- */
// ブラウザの confirm() が使えない環境（埋め込み表示など）でも動く確認ダイアログ
function ask(msg) {
  return new Promise(res => {
    const d = $('#askDlg');
    $('#askMsg').textContent = msg;
    const done = v => { d.close(); res(v); };
    $('#askOk').onclick = () => done(true);
    $('#askCancel').onclick = () => done(false);
    d.oncancel = () => res(false);
    d.showModal();
  });
}
async function copyData() {
  try { await navigator.clipboard.writeText(JSON.stringify(S)); toast('データをコピーしました（メモ等に貼って保存）'); }
  catch (e) { toast('コピーできませんでした'); }
}
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
}
function showTab(name) {
  $$('.tab').forEach(s => s.classList.toggle('active', s.id === 'tab-' + name));
  $$('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  $('#datebar').style.visibility = name === 'log' ? 'visible' : 'hidden';
  if (name === 'weight') renderWeight();
  if (name === 'settings') renderSettings();
  window.scrollTo(0, 0);
}
function renderAll() { renderLog(); renderWeight(); renderSettings(); }

function bind() {
  $('#prevDay').onclick = () => shiftDay(-1);
  $('#nextDay').onclick = () => shiftDay(1);
  $('#dateLabel').onclick = () => { const p = $('#datePick'); if (p.showPicker) p.showPicker(); else p.click(); };
  $('#datePick').onchange = e => { if (e.target.value) { cur = e.target.value; renderLog(); } };
  $('#tabs').onclick = e => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); };

  $('#meals').onclick = e => {
    const add = e.target.closest('[data-add]');
    if (add) return openSearch(add.dataset.add);
    const ed = e.target.closest('[data-edit]');
    if (ed) { const [m, i] = ed.dataset.edit.split(':'); return editItem(m, +i); }
    const cp = e.target.closest('[data-copy]');
    if (cp) {
      const d = parseYmd(cur); d.setDate(d.getDate() - 1);
      const prev = S.days[ymd(d)];
      const items = prev && prev[cp.dataset.copy];
      if (!items || !items.length) return toast('前日の記録がありません');
      dayOf(cur)[cp.dataset.copy] = items.map(x => Object.assign({}, x));
      save(); renderLog(); toast('コピーしました');
    }
  };

  $$('dialog [data-close]').forEach(b => { b.onclick = () => b.closest('dialog').close(); });
  $$('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));
  let st;
  $('#searchInput').oninput = () => {
    clearTimeout(st);
    st = setTimeout(() => { if (searchSrc === 'recent' && $('#searchInput').value.trim()) setSeg('all'); else renderResults(); }, 120);
  };
  $('#photoBtn').onclick = () => openPhoto('claude');
  $('#photoFreeBtn').onclick = () => openPhoto('free');
  $('#photoFile').onchange = e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f || !FOODS) return;
    $('#photoStatus').textContent = ''; $('#photoList').innerHTML = '';
    $('#photoDlg').showModal();
    window.PFCPhoto.analyze(f, photoCtx, photoMode);
  };
  $('#photoList').addEventListener('change', e => window.PFCPhoto.onInput(e, photoCtx));
  $('#photoList').addEventListener('input', e => window.PFCPhoto.onInput(e, photoCtx));
  $('#photoAdd').onclick = () => window.PFCPhoto.commit(photoCtx);
  $('#photoCands').onclick = e => window.PFCPhoto.onCand(e, photoCtx);
  $('#searchSeg').onclick = e => { const b = e.target.closest('button'); if (b) setSeg(b.dataset.src); };
  $('#results').onclick = e => {
    const li = e.target.closest('[data-pick]');
    if (!li) return;
    const src = resolveKey(li.dataset.pick);
    if (src) openAmount(src, pickMeal);
  };
  $('#amountInput').oninput = updatePreview;
  $('#amountInput').onkeydown = e => { if (e.key === 'Enter') commitAmount(); };
  $('#amountChips').onclick = e => { const b = e.target.closest('button'); if (b) { $('#amountInput').value = b.dataset.v; updatePreview(); } };
  $('#amountOk').onclick = commitAmount;
  $('#amountDelete').onclick = () => {
    const { meal, editIndex } = amountCtx;
    dayOf(cur)[meal].splice(editIndex, 1);
    save(); $('#amountDlg').close(); renderLog(); toast('消しました');
  };

  $('#weightForm').onsubmit = e => {
    e.preventDefault();
    const w = parseFloat($('#weightInput').value);
    if (!(w > 0)) return;
    S.weights[ymd(new Date())] = r1(w);
    if (S.profile) S.profile.weight = r1(w);
    save(); renderWeight(); renderLog(); toast('記録しました');
  };
  $('#weightList').onclick = e => {
    const b = e.target.closest('[data-delw]');
    if (b) ask('この日の体重を消しますか？').then(ok => { if (ok) { delete S.weights[b.dataset.delw]; save(); renderWeight(); } });
  };

  $('#profileForm').onsubmit = saveProfile;
  $('#addMyFood').onclick = () => openMyFood();
  $('#myFoodList').onclick = e => { const b = e.target.closest('[data-editmy]'); if (b) openMyFood(b.dataset.editmy); };
  $('#myFoodForm').onsubmit = saveMyFood;
  $('#myFoodDelete').onclick = async () => {
    if (!await ask('このマイ食品を削除しますか？（過去の記録は残ります）')) return;
    S.myFoods = S.myFoods.filter(x => x.id !== editingMy);
    S.recent = S.recent.filter(k => k !== 'm:' + editingMy);
    save(); $('#myFoodDlg').close(); renderSettings();
  };
  $('#healthBtn').onclick = () => $('#healthFile').click();
  $('#healthFile').onchange = e => { if (e.target.files[0]) onHealthFile(e.target.files[0]); e.target.value = ''; };
  $('#healthResult').onclick = e => { if (e.target.id === 'healthImport') applyHealth(); };
  $('#exportBtn').onclick = exportData;
  $('#copyBtn').onclick = copyData;
  $('#importBtn').onclick = () => $('#importFile').click();
  $('#importFile').onchange = e => { if (e.target.files[0]) importData(e.target.files[0]); e.target.value = ''; };
  $('#resetBtn').onclick = async () => {
    if (!await ask('食事・体重・マイ食品・設定をすべて消します。元に戻せません。よろしいですか？')) return;
    S = defaultState(); save(); renderAll(); toast('消しました');
  };
}

async function init() {
  $('#appVer').textContent = APP_VERSION;
  bind();
  renderAll();
  if (!S.profile) showTab('settings');
  window.PFCPhoto.setup();
  try { await loadFoods(); renderLog(); }
  catch (e) { toast('食品データを読み込めませんでした'); }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
init();
