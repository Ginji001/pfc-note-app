'use strict';
/* 写真から食事を推定する（Claude の sample 機能を使う。使えない環境ではボタンを出さない）
   Claude には成分表の検索ツールを渡し、食品番号と量(g)を選んでもらう。
   成分表にないもの（外食・市販品など）は Claude の推定値をそのまま使う。 */
const Photo = (() => {
  let sample = null;
  let items = [];   // [{label, no, food, grams, est:{kcal,prot,fat,cho}, on}]
  let busy = false;
  let cands = [];   // 無料版の料理候補

  function show() { document.querySelectorAll('.photo-only').forEach(el => { el.hidden = false; }); }
  async function setup() {
    // 無料版はいつでも使える。Claudeが使えると分かったら「Claudeで推定」も出す
    try {
      if (!window.claude || !window.claude.use) return;
      const s = await window.claude.use('sample');
      if (!s) return;
      const lim = s.limits ? await s.limits() : { images: true };
      if (!lim || !lim.images) return;
      sample = s;
      show();
    } catch (e) { /* Claudeが使えないときは無料版のまま */ }
  }

  async function analyzeFree(file, ctx) {
    const st = document.getElementById('photoStatus');
    const list = document.getElementById('photoList');
    const cbox = document.getElementById('photoCands');
    try {
      st.textContent = window.PFCFree.loaded ? '判定しています…' : '画像AIを読み込んでいます… 0%（初回だけ約85MB）';
      cands = await window.PFCFree.classify(file, p => { st.textContent = `画像AIを読み込んでいます… ${Math.floor(p * 100)}%（初回だけ約85MB）`; if (p >= 1) st.textContent = '判定しています…'; });
      st.textContent = '近い料理を選んで、量を直してから「まとめて追加」を押してください（AIの候補なので目安です）。';
      cbox.innerHTML = cands.map((c, i) => `<button type="button" data-cand="${i}" class="${i === 0 ? 'active' : ''}">${ctx.esc(c.ja)}<small>${Math.max(1, Math.round(c.p * 100))}%</small></button>`).join('');
      cbox.hidden = false;
      pickCand(0, ctx);
    } catch (e) {
      st.textContent = 'この端末では写真の判定ができませんでした。手で検索して追加してください。';
      list.innerHTML = '';
    }
  }
  function pickCand(i, ctx) {
    document.querySelectorAll('#photoCands button').forEach(b => b.classList.toggle('active', +b.dataset.cand === i));
    items = cands[i].parts.map(([no, g]) => { const food = ctx.food(no); return { label: food ? food.name : no, food, grams: g, est: null, on: true }; }).filter(x => x.food);
    render(ctx, true);
  }

  // 長辺1280pxのJPEGにする（送るデータを小さく）
  async function shrink(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
      const k = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return await new Promise(res => c.toBlob(res, 'image/jpeg', 0.85));
    } finally { URL.revokeObjectURL(url); }
  }

  function parseJson(text) {
    const m = text.match(/\[[\s\S]*\]/);
    if (!m) throw new Error('no json');
    return JSON.parse(m[0]);
  }

  const PROMPT = `あなたは管理栄養士です。添付の食事の写真に写っている料理・食品を、一品ずつ見分けて量を推定してください。
手順：
1. 一品ずつ search_foods ツールで「日本食品標準成分表」から近い食品を探す（ひらがな・カタカナ・漢字の短い語で。例：めし、鶏卵、キャベツ、みそ汁）。
2. 単品の食品なら、その食品番号(no)と可食部の重さ(g)を選ぶ。
3. 料理（カレー、ラーメン、定食のおかず等）で成分表に近いものが無いときは、主な材料に分けて登録するか、no を null にして一人前の推定値（kcal, prot, fat, cho）を入れる。
4. 量は、器や箸・手の大きさから現実的に推定する。迷ったら一般的な一人前。
最後に、説明なしで次の形式の JSON 配列だけを出力する：
[{"label":"写真での呼び名","no":"01088" または null,"grams":150,"kcal":数値,"prot":数値,"fat":数値,"cho":数値}]
（no があるときも、あなたの推定 kcal/prot/fat/cho を入れる。料理が写っていなければ [] を返す）`;

  async function analyze(file, ctx, mode) {
    if (busy) return;
    busy = true;
    const st = document.getElementById('photoStatus');
    const list = document.getElementById('photoList');
    const prev = document.getElementById('photoPreview');
    document.getElementById('photoAdd').hidden = true;
    document.getElementById('photoCands').hidden = true;
    list.innerHTML = '';
    prev.src = URL.createObjectURL(file); prev.hidden = false;
    if (mode !== 'claude' || !sample) { try { await analyzeFree(file, ctx); } finally { busy = false; } return; }
    st.textContent = '写真を解析しています…（20秒ほどかかります）';
    try {
      const blob = await shrink(file);
      const tools = [{
        name: 'search_foods',
        description: '日本食品標準成分表（八訂）増補2023年を食品名で検索し、上位8件の食品番号・名前・100gあたりのkcalを返す',
        inputSchema: { type: 'object', properties: { query: { type: 'string', description: '食品名（例：めし、鶏卵、キャベツ）' } }, required: ['query'] },
        execute: ({ query }) => ctx.search(String(query || '')).slice(0, 8).map(f => ({ no: f.no, name: f.name, kcal_per_100g: f.kcal })),
      }];
      const res = await sample(PROMPT, { images: [blob], tools, modelTier: 'default', cache: false });
      const arr = parseJson(res.text || '');
      items = arr.filter(x => x && x.label).map(x => {
        const food = x.no ? ctx.food(String(x.no).padStart(5, '0')) : null;
        const n = k => (typeof x[k] === 'number' && isFinite(x[k]) ? x[k] : 0);
        return { label: String(x.label), food, grams: Math.max(1, Math.round(n('grams') || 100)), est: { kcal: n('kcal'), prot: n('prot'), fat: n('fat'), cho: n('cho') }, on: true };
      });
      if (!items.length) { st.textContent = '食べ物が見つかりませんでした。別の写真で試してください。'; return; }
      st.textContent = '推定しました。量を直して「まとめて追加」を押してください（写真からの推定なので目安です）。';
      render(ctx);
    } catch (e) {
      st.textContent = e && e.code === 'not_granted' ? 'Claudeへの解析が許可されませんでした。'
        : e && e.code === 'rate_limited' ? 'いまは混み合っています。少し待ってからもう一度試してください。'
        : '解析できませんでした。もう一度試すか、手で検索して追加してください。';
    } finally { busy = false; }
  }

  function nutr(it) {
    if (it.food && it.food.kcal != null) {
      const k = it.grams / 100;
      return { kcal: it.food.kcal * k, prot: (it.food.prot || 0) * k, fat: (it.food.fat || 0) * k, cho: (it.food.cho || 0) * k };
    }
    return it.est;
  }

  function render(ctx, free) {
    const list = document.getElementById('photoList');
    list.innerHTML = items.map((it, i) => {
      const v = nutr(it);
      const sub = free ? '成分表 ・ 1人前の目安' : it.food ? `成分表：${ctx.esc(it.food.name)}` : 'Claudeの推定値（成分表に該当なし）';
      return `<li><label class="chk"><input type="checkbox" data-pi="${i}" ${it.on ? 'checked' : ''}>
        <span class="nm">${ctx.esc(it.label)}<small>${sub}</small></span></label>
        <span class="pg">${it.food ? `<input type="number" inputmode="decimal" min="1" data-pg="${i}" value="${it.grams}"><span>g</span>` : ''}
        <b>${Math.round(v.kcal)}<small>kcal</small></b></span></li>`;
    }).join('');
    document.getElementById('photoAdd').hidden = false;
  }

  function onInput(e, ctx) {
    const c = e.target.closest('[data-pi]');
    if (c) { items[+c.dataset.pi].on = c.checked; return; }
    const g = e.target.closest('[data-pg]');
    if (g) {
      const it = items[+g.dataset.pg]; const v = parseFloat(g.value);
      if (v > 0) { it.grams = v; const b = g.closest('li').querySelector('b'); b.firstChild.textContent = Math.round(nutr(it).kcal); }
    }
  }

  function commit(ctx) {
    const chosen = items.filter(it => it.on);
    if (!chosen.length) { ctx.toast('追加するものを選んでください'); return; }
    chosen.forEach((it, i) => {
      if (it.food) ctx.add({ type: 's', food: it.food }, it.grams);
      else ctx.add({ type: 'a', food: { id: 'a' + Date.now().toString(36) + i, name: it.label + '（写真から推定）', unit: '1人前', kcal: it.est.kcal, prot: it.est.prot, fat: it.est.fat, cho: it.est.cho, fib: null, nacl: null } }, 1);
    });
    items = [];
    ctx.done(chosen.length);
  }

  function onCand(e, ctx) { const b = e.target.closest('[data-cand]'); if (b) pickCand(+b.dataset.cand, ctx); }
  return { setup, analyze, onInput, onCand, commit, get ready() { return !!sample; } };
})();
window.PFCPhoto = Photo;
