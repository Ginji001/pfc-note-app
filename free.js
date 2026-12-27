'use strict';
/* 無料の写真判定：スマホの中で CLIP（画像AI）を動かし、料理名の候補を出す（量は推定しない）
   モデル：OpenAI CLIP ViT-B/32 の画像側（4bit量子化 ONNX、約85MB）。初回だけ読み込む。
   料理名ごとの文章ベクトルは事前計算済み（data/food_labels.json）。 */
const FreeVision = (() => {
  // 配信できる形式の都合で、モデルは base64 テキスト4つに分けて置いている
  const PARTS = [0, 1, 2, 3].map(i => `models/clip-vision-q4.${i}.txt`);
  const TOTAL = 84857152;
  const CACHE = 'pfc-note-model-v1';
  let session = null, labels = null, emb = null, loading = null;

  function loadScript(src) {
    return new Promise((res, rej) => {
      if (window.ort) return res();
      const s = document.createElement('script');
      s.src = src; s.onload = res; s.onerror = () => rej(new Error('script'));
      document.head.appendChild(s);
    });
  }

  // base64（ASCIIのバイト列）→ バイナリ。大きな文字列を作らずに変換する
  function b64decode(src) {
    const T = new Uint8Array(256).fill(255);
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    for (let i = 0; i < 64; i++) T[A.charCodeAt(i)] = i;
    let len = src.length; while (len && (src[len - 1] === 61 || T[src[len - 1]] === 255)) len--;
    const out = new Uint8Array(Math.floor(len * 3 / 4));
    let o = 0, buf = 0, bits = 0;
    for (let i = 0; i < len; i++) {
      const v = T[src[i]]; if (v === 255) continue;
      buf = (buf << 6) | v; bits += 6;
      if (bits >= 8) { bits -= 8; out[o++] = (buf >> bits) & 255; }
    }
    return o === out.length ? out : out.subarray(0, o);
  }

  async function getPart(url, onBytes) {
    let cache = null;
    try { cache = await caches.open(CACHE); const hit = await cache.match(url); if (hit) { const b = await hit.arrayBuffer(); onBytes(Math.ceil(b.byteLength / 3) * 4); return new Uint8Array(b); } } catch (e) { cache = null; }
    const res = await fetch(url);
    if (!res.ok) throw new Error('fetch ' + res.status);
    const reader = res.body.getReader();
    const chunks = []; let n = 0;
    for (;;) { const r = await reader.read(); if (r.done) break; chunks.push(r.value); n += r.value.length; onBytes(r.value.length); }
    const txt = new Uint8Array(n); let o = 0; for (const c of chunks) { txt.set(c, o); o += c.length; }
    const out = b64decode(txt);
    try { if (cache) await cache.put(url, new Response(out.slice(0))); } catch (e) { /* 保存できなくても続ける */ }
    return out;
  }

  async function load(onProgress) {
    if (session) return;
    if (loading) return loading;
    loading = (async () => {
      await loadScript('vendor/ort/ort.wasm.min.js');
      const ort = window.ort;
      ort.env.wasm.wasmPaths = new URL('vendor/ort/', location.href).href;
      ort.env.wasm.numThreads = 1;
      const lj = await (await fetch('data/food_labels.json')).json();
      labels = lj.labels;
      const bin = Uint8Array.from(atob(lj.emb), c => c.charCodeAt(0));
      emb = new Float32Array(bin.buffer);
      let got = 0;
      const tick = n => { got += n; onProgress && onProgress(Math.min(1, got / TOTAL)); };
      const parts = [];
      for (const u of PARTS) parts.push(await getPart(u, tick));
      const model = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
      let o = 0; for (const p of parts) { model.set(p, o); o += p.length; }
      session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    })();
    try { await loading; } finally { loading = null; }
  }

  // CLIP の前処理：短辺224にそろえて中央224×224を切り出し、平均・標準偏差で正規化（NCHW）
  async function toTensor(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
      const W = img.naturalWidth, H = img.naturalHeight, k = 224 / Math.min(W, H);
      const w = Math.round(W * k), h = Math.round(H * k);
      // いったん縮小してから切り出す（段階的に縮めて画質を保つ）
      let src = img, sw = W, sh = H;
      while (sw / 2 > w) {
        const c = document.createElement('canvas'); c.width = Math.round(sw / 2); c.height = Math.round(sh / 2);
        const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, c.width, c.height);
        src = c; sw = c.width; sh = c.height;
      }
      const c = document.createElement('canvas'); c.width = 224; c.height = 224;
      const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
      g.drawImage(src, -Math.floor((w - 224) / 2), -Math.floor((h - 224) / 2), w, h);
      const d = g.getImageData(0, 0, 224, 224).data;
      const mean = [0.48145466, 0.4578275, 0.40821073], std = [0.26862954, 0.26130258, 0.27577711];
      const t = new Float32Array(3 * 224 * 224);
      for (let i = 0; i < 224 * 224; i++) for (let ch = 0; ch < 3; ch++) t[ch * 50176 + i] = (d[i * 4 + ch] / 255 - mean[ch]) / std[ch];
      return t;
    } finally { URL.revokeObjectURL(url); }
  }

  async function classify(file, onProgress) {
    await load(onProgress);
    const t = await toTensor(file);
    const out = await session.run({ pixel_values: new window.ort.Tensor('float32', t, [1, 3, 224, 224]) });
    const v = out.image_embeds.data;
    let nrm = 0; for (let i = 0; i < 512; i++) nrm += v[i] * v[i]; nrm = Math.sqrt(nrm);
    const sc = labels.map((_, j) => { let s = 0; for (let i = 0; i < 512; i++) s += emb[j * 512 + i] * v[i]; return 100 * s / nrm; });
    const mx = Math.max(...sc); const ex = sc.map(s => Math.exp(s - mx)); const sum = ex.reduce((a, b) => a + b, 0);
    return labels.map((l, j) => ({ ja: l.ja, parts: l.parts, p: ex[j] / sum }))
      .sort((a, b) => b.p - a.p).slice(0, 6);
  }

  return { classify, get loaded() { return !!session; } };
})();
window.PFCFree = FreeVision;
