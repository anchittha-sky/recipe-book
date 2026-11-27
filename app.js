/* สมุดสูตรอาหาร — PWA (ข้อมูลเก็บในเครื่องด้วย IndexedDB) */
'use strict';

const CATS = [
  { id: 'savory', name: 'ของคาว', icon: '🍲' },
  { id: 'bakery', name: 'เบเกอรี่', icon: '🥐' },
  { id: 'drink',  name: 'เครื่องดื่ม', icon: '🥤' },
  { id: 'salad',  name: 'My Salad', icon: '🥗' },
];
const catOf = id => CATS.find(c => c.id === id) || CATS[0];
const DEFAULT_UNITS = ['กรัม', 'กิโลกรัม', 'มล.', 'ลิตร', 'ช้อนชา', 'ช้อนโต๊ะ', 'ถ้วย', 'ชิ้น', 'ตัว', 'ฟอง', 'แพ็ค', 'กลีบ', 'เม็ด', 'ใบ', 'ต้น', 'ลูก', 'หยิบมือ', 'ขวด', 'กระป๋อง'];

/* ---------- IndexedDB ---------- */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('recipe-book', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('recipes', { keyPath: 'id' });
        d.createObjectStore('meta', { keyPath: 'k' });
      };
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  tx(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(store, mode);
      const s = t.objectStore(store);
      const out = fn(s);
      t.oncomplete = () => res(out && out.result !== undefined ? out.result : undefined);
      t.onerror = () => rej(t.error);
    });
  },
  all(store) { return this.tx(store, 'readonly', s => s.getAll()); },
  put(store, v) { return this.tx(store, 'readwrite', s => s.put(v)); },
  del(store, k) { return this.tx(store, 'readwrite', s => s.delete(k)); },
  async getMeta(k, def) { const v = await this.tx('meta', 'readonly', s => s.get(k)); return v ? v.v : def; },
  setMeta(k, v) { return this.put('meta', { k, v }); },
};

/* ---------- state ---------- */
const S = {
  recipes: [],
  ingDict: [],   // ชื่อวัตถุดิบที่เคยใช้
  units: [],
  q: '',
  cat: 'all',
  cols: 3,
  draft: null,
};

const $ = (sel, el = document) => el.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const app = () => $('#app');

function toast(msg, ms = 2200) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}
function busy(msg) {
  const b = document.createElement('div');
  b.className = 'busy'; b.textContent = msg;
  document.body.appendChild(b);
  return () => b.remove();
}
function sheet(html, bind) {
  const sc = document.createElement('div');
  sc.className = 'scrim';
  sc.innerHTML = `<div class="sheet">${html}</div>`;
  sc.addEventListener('click', e => { if (e.target === sc) sc.remove(); });
  document.body.appendChild(sc);
  bind && bind(sc, () => sc.remove());
  return sc;
}
function confirmBox(msg, okText = 'ยืนยัน', danger = true) {
  return new Promise(res => {
    sheet(`<h3>${esc(msg)}</h3>
      <button class="btn ${danger ? 'danger' : ''} block" data-ok>${esc(okText)}</button>
      <button class="btn ghost block" data-no>ยกเลิก</button>`, (sc, close) => {
      sc.querySelector('[data-ok]').onclick = () => { close(); res(true); };
      sc.querySelector('[data-no]').onclick = () => { close(); res(false); };
    });
  });
}

/* ---------- ค้นหาแบบไม่ต้องตรงทุกตัว ---------- */
const TONE = /[็-๎ัิ-ฺ]/g; // วรรณยุกต์ + สระบน/ล่าง
const norm = s => String(s || '').toLowerCase().replace(/\s+/g, '').replace(/[()\-_.,]/g, '');
const loose = s => norm(s).replace(TONE, '');
function bigrams(s) { const a = []; for (let i = 0; i < s.length - 1; i++) a.push(s.slice(i, i + 2)); return a; }
function dice(a, b) {
  if (!a || !b) return 0;
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const A = bigrams(a), B = bigrams(b); const m = new Map();
  A.forEach(x => m.set(x, (m.get(x) || 0) + 1));
  let hit = 0;
  B.forEach(x => { const c = m.get(x); if (c) { hit++; m.set(x, c - 1); } });
  return (2 * hit) / (A.length + B.length);
}
function isSubseq(q, t) { let i = 0; for (const ch of t) { if (ch === q[i]) i++; if (i === q.length) return true; } return q.length === 0; }
/** คะแนน 0..1 ว่า query ตรงกับ target แค่ไหน */
function fuzzy(q, t) {
  const nq = norm(q), nt = norm(t);
  if (!nq) return 1;
  if (nt === nq) return 1;
  if (nt.startsWith(nq)) return 0.97;
  if (nt.includes(nq)) return 0.93;
  const lq = loose(q), lt = loose(t);
  if (lq && lt.includes(lq)) return 0.85;
  if (nq.length >= 2 && isSubseq(nq, nt)) return 0.7;
  // แต่ละคำที่พิมพ์ (คั่นด้วยเว้นวรรค) ต้องเจอทุกคำ
  const words = String(q).trim().split(/\s+/).filter(Boolean);
  if (words.length > 1 && words.every(w => loose(t).includes(loose(w)))) return 0.8;
  // คล้ายกันโดยรวม (พิมพ์ผิดเล็กน้อย)
  let best = dice(lq, lt);
  if (lt.length > lq.length) { // เทียบกับช่วงย่อยที่ยาวพอๆ กัน
    for (let i = 0; i + lq.length <= lt.length; i++) best = Math.max(best, dice(lq, lt.slice(i, i + lq.length + 1)));
  }
  return best * 0.75;
}
function highlight(text, q) {
  const nq = String(q || '').trim();
  if (!nq) return esc(text);
  const i = text.toLowerCase().indexOf(nq.toLowerCase());
  if (i < 0) return esc(text);
  return esc(text.slice(0, i)) + '<mark>' + esc(text.slice(i, i + nq.length)) + '</mark>' + esc(text.slice(i + nq.length));
}

/* ---------- รูปภาพ: ย่อขนาดก่อนเก็บ ---------- */
function pickImage() {
  return new Promise(res => {
    const inp = $('#filepick');
    inp.value = '';
    inp.onchange = async () => {
      const f = inp.files && inp.files[0];
      if (!f) return res(null);
      const done = busy('กำลังเตรียมรูป…');
      try { res(await shrink(f)); } catch (e) { toast('เปิดรูปไม่ได้'); res(null); }
      finally { done(); }
    };
    inp.click();
  });
}
function shrink(file, max = 1280, q = 0.82) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      let { width: w, height: h } = img;
      const r = Math.min(1, max / Math.max(w, h));
      w = Math.round(w * r); h = Math.round(h * r);
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      res(c.toDataURL('image/jpeg', q));
    };
    img.onerror = e => { URL.revokeObjectURL(url); rej(e); };
    img.src = url;
  });
}

/* ---------- data helpers ---------- */
async function loadAll() {
  S.recipes = await DB.all('recipes');
  S.ingDict = await DB.getMeta('ingDict', []);
  S.units = await DB.getMeta('units', DEFAULT_UNITS.slice());
  S.cols = await DB.getMeta('cols', window.innerWidth >= 700 ? 4 : 3);
}
async function saveRecipe(r) {
  r.updatedAt = Date.now();
  await DB.put('recipes', r);
  const i = S.recipes.findIndex(x => x.id === r.id);
  if (i >= 0) S.recipes[i] = r; else S.recipes.push(r);
  // จำชื่อวัตถุดิบ/หน่วยใหม่
  let changedI = false, changedU = false;
  r.ingredients.forEach(g => {
    const n = g.name.trim(), u = (g.unit || '').trim();
    if (n && !S.ingDict.some(x => norm(x) === norm(n))) { S.ingDict.push(n); changedI = true; }
    if (u && !S.units.some(x => norm(x) === norm(u))) { S.units.push(u); changedU = true; }
  });
  if (changedI) await DB.setMeta('ingDict', S.ingDict);
  if (changedU) await DB.setMeta('units', S.units);
}
const usageCount = name => S.recipes.filter(r => r.ingredients.some(g => norm(g.name) === norm(name))).length;
const getRecipe = id => S.recipes.find(r => r.id === id);

/* ---------- router ---------- */
function go(hash) { location.hash = hash; }
window.addEventListener('hashchange', route);
function route() {
  hideAC();
  const h = location.hash.replace(/^#\/?/, '');
  const [p, id, sub] = h.split('/');
  window.scrollTo(0, 0);
  if (p === 'r' && getRecipe(id)) return viewRecipe(getRecipe(id), sub === 'steps' ? 'steps' : 'ing');
  if (p === 'edit' && getRecipe(id)) return editRecipe(getRecipe(id));
  if (p === 'new') return editRecipe(null);
  if (p === 'settings') return viewSettings();
  return viewHome();
}

/* ================= หน้าแรก ================= */
function viewHome() {
  app().innerHTML = `
    <div class="bar">
      <img src="icon-192.png" alt="" style="width:34px;height:34px;border-radius:9px">
      <h1>สมุดสูตรอาหาร</h1>
      <button class="ib" data-go="#/settings" aria-label="ตั้งค่า">⚙️</button>
    </div>
    <div class="wrap">
      <div class="search">
        <span class="s-ic">🔍</span>
        <input id="q" type="search" placeholder="ค้นหาเมนู เช่น ตำ, กุ้ง, เค้ก…" value="${esc(S.q)}" autocomplete="off">
      </div>
      <div class="chips">
        <button class="chip ${S.cat === 'all' ? 'on' : ''}" data-cat="all">ทั้งหมด</button>
        ${CATS.map(c => `<button class="chip ${S.cat === c.id ? 'on' : ''}" data-cat="${c.id}">${c.icon} ${c.name}</button>`).join('')}
      </div>
      <div id="list"></div>
    </div>
    <button class="fab" data-go="#/new">＋ เพิ่มสูตร</button>`;
  const q = $('#q');
  q.addEventListener('input', () => { S.q = q.value; renderList(); });
  app().querySelectorAll('[data-cat]').forEach(b => b.onclick = () => {
    S.cat = b.dataset.cat;
    app().querySelectorAll('[data-cat]').forEach(x => x.classList.toggle('on', x === b));
    renderList();
  });
  renderList();
}
function renderList() {
  const box = $('#list'); if (!box) return;
  let items = S.recipes.filter(r => S.cat === 'all' || r.category === S.cat);
  if (S.q.trim()) {
    items = items.map(r => {
      // หาจากชื่อเมนูเป็นหลัก และหาจากวัตถุดิบเป็นรอง
      const sName = fuzzy(S.q, r.name);
      const sIng = Math.max(0, ...r.ingredients.map(g => fuzzy(S.q, g.name))) * 0.6;
      return { r, s: Math.max(sName, sIng), byIng: sIng > sName };
    }).filter(x => x.s >= 0.42).sort((a, b) => b.s - a.s);
  } else {
    items = items.sort((a, b) => b.updatedAt - a.updatedAt).map(r => ({ r }));
  }
  if (!items.length) {
    box.innerHTML = S.recipes.length
      ? `<div class="empty"><div class="big">🤔</div>ไม่พบเมนูที่ตรงกับ “${esc(S.q)}”</div>`
      : `<div class="empty"><div class="big">📖</div>ยังไม่มีสูตรอาหาร<br>กด <b>＋ เพิ่มสูตร</b> เพื่อเริ่มจดสูตรแรก</div>`;
    return;
  }
  box.innerHTML = `<div class="grid">${items.map(({ r, byIng }) => {
    const c = catOf(r.category);
    const ingHit = byIng ? r.ingredients.find(g => fuzzy(S.q, g.name) >= 0.42) : null;
    return `<button class="rcard" data-go="#/r/${r.id}">
      <div class="ph">${r.photo ? `<img src="${r.photo}" alt="" loading="lazy">` : c.icon}</div>
      <div class="bd">
        <div class="nm">${highlight(r.name, S.q)}</div>
        <div class="meta"><span class="badge b-${c.id}">${c.name}</span> · ${r.ingredients.length} วัตถุดิบ · ${r.steps.length} ขั้นตอน</div>
        ${ingHit ? `<div class="meta">มี ${highlight(ingHit.name, S.q)}</div>` : ''}
      </div></button>`;
  }).join('')}</div>`;
}

/* ================= หน้าแสดงสูตร ================= */
function fmtQty(g) { return [g.qty, g.unit].filter(x => String(x || '').trim()).join(' '); }

function viewRecipe(r, tab) {
  const c = catOf(r.category);
  app().innerHTML = `
    <div class="bar">
      <button class="ib" data-go="#/" aria-label="กลับ">←</button>
      <h1>${esc(r.name)}</h1>
      <button class="ib" id="pdfBtn" aria-label="PDF">📄</button>
      <button class="ib" data-go="#/edit/${r.id}" aria-label="แก้ไข">✏️</button>
    </div>
    <div class="hero" id="hero">
      ${r.photo ? `<img src="${r.photo}" alt=""><button class="chg" id="heroChg">📷 เปลี่ยนรูป</button>`
                : `<button class="add" id="heroAdd"><span>📷</span>เพิ่มรูปอาหาร</button>`}
    </div>
    <div class="rhead">
      <h2>${esc(r.name)}</h2>
      <div class="sub"><span class="badge b-${c.id}">${c.icon} ${c.name}</span>${r.servings ? `<span>🍽️ ${esc(r.servings)}</span>` : ''}</div>
    </div>
    <div class="tabs">
      <button class="tab ${tab === 'ing' ? 'on' : ''}" data-tab="ing">🧺 วัตถุดิบ (${r.ingredients.length})</button>
      <button class="tab ${tab === 'steps' ? 'on' : ''}" data-tab="steps">👩‍🍳 วิธีทำ (${r.steps.length})</button>
    </div>
    <div class="wrap" id="tabBody"></div>`;

  const setHero = async () => {
    const img = await pickImage(); if (!img) return;
    r.photo = img; await saveRecipe(r); viewRecipe(r, tab); toast('บันทึกรูปแล้ว');
  };
  const ha = $('#heroAdd') || $('#heroChg'); if (ha) ha.onclick = setHero;
  $('#pdfBtn').onclick = () => pdfMenu(r);
  app().querySelectorAll('[data-tab]').forEach(b => b.onclick = () => {
    history.replaceState(null, '', `#/r/${r.id}${b.dataset.tab === 'steps' ? '/steps' : ''}`);
    viewRecipeTab(r, b.dataset.tab);
    app().querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('on', x === b));
  });
  viewRecipeTab(r, tab);
}

function viewRecipeTab(r, tab) {
  const body = $('#tabBody');
  if (tab === 'ing') {
    body.innerHTML = r.ingredients.length ? `
      <table class="ing-table">${r.ingredients.map((g, i) => `
        <tr><td class="n">${i + 1}.</td><td>${esc(g.name)}${g.note ? `<span class="note">${esc(g.note)}</span>` : ''}</td><td class="q">${esc(fmtQty(g))}</td></tr>`).join('')}
      </table>` : `<div class="empty">ยังไม่มีวัตถุดิบ<br><button class="btn soft" data-go="#/edit/${r.id}" style="margin-top:10px">✏️ เพิ่มวัตถุดิบ</button></div>`;
    if (r.note) body.innerHTML += `<div class="notebox">📝 ${esc(r.note)}</div>`;
    return;
  }
  // SOP
  body.innerHTML = `
    <div class="toolrow">
      <div class="seg" id="colSeg">${[2, 3, 4].map(n => `<button data-col="${n}" class="${S.cols === n ? 'on' : ''}">${n} คอลัมน์</button>`).join('')}</div>
      <button class="btn ghost" id="pdfSop">📄 PDF</button>
    </div>
    ${r.steps.length ? `<div class="sop c${S.cols}">${r.steps.map((s, i) => `
      <div class="step">
        <div class="simg">
          <span class="num">${i + 1}</span>
          ${s.photo ? `<img src="${s.photo}" alt=""><button class="cam" data-sphoto="${i}" aria-label="เปลี่ยนรูป">📷</button>`
                    : `<button class="up" data-sphoto="${i}"><b>＋</b>เพิ่มรูป</button>`}
        </div>
        <div class="stx">${esc(s.text)}</div>
      </div>`).join('')}</div>
      <p style="color:var(--muted);font-size:13px;text-align:center;margin-top:14px">แตะ ＋ หรือ 📷 ที่ช่องรูปเพื่อใส่รูปประกอบขั้นตอนได้เลย</p>`
    : `<div class="empty">ยังไม่มีขั้นตอนการทำ<br><button class="btn soft" data-go="#/edit/${r.id}" style="margin-top:10px">✏️ เพิ่มขั้นตอน</button></div>`}`;
  body.querySelectorAll('[data-col]').forEach(b => b.onclick = async () => {
    S.cols = +b.dataset.col; await DB.setMeta('cols', S.cols); viewRecipeTab(r, 'steps');
  });
  body.querySelectorAll('[data-sphoto]').forEach(b => b.onclick = async () => {
    const i = +b.dataset.sphoto;
    if (r.steps[i].photo) {
      const act = await new Promise(res => sheet(`<h3>รูปขั้นตอนที่ ${i + 1}</h3>
        <button class="btn block" data-a="chg">📷 เปลี่ยนรูป</button>
        <button class="btn danger block" data-a="del">🗑️ ลบรูป</button>
        <button class="btn ghost block" data-a="">ยกเลิก</button>`, (sc, close) =>
        sc.querySelectorAll('[data-a]').forEach(x => x.onclick = () => { close(); res(x.dataset.a); })));
      if (act === 'del') { r.steps[i].photo = ''; await saveRecipe(r); viewRecipeTab(r, 'steps'); return; }
      if (act !== 'chg') return;
    }
    const img = await pickImage(); if (!img) return;
    r.steps[i].photo = img; await saveRecipe(r); viewRecipeTab(r, 'steps'); toast(`บันทึกรูปขั้นตอนที่ ${i + 1} แล้ว`);
  });
  $('#pdfSop').onclick = () => pdfMenu(r);
}

/* ================= หน้าจดบันทึก / แก้ไข ================= */
function editRecipe(r) {
  S.draft = r ? JSON.parse(JSON.stringify(r)) : {
    id: uid(), name: '', category: '', photo: '', servings: '', note: '',
    ingredients: [{ name: '', qty: '', unit: '', note: '' }], steps: [{ text: '', photo: '' }], createdAt: Date.now(),
  };
  if (!S.draft.ingredients.length) S.draft.ingredients.push({ name: '', qty: '', unit: '', note: '' });
  if (!S.draft.steps.length) S.draft.steps.push({ text: '', photo: '' });
  const isNew = !r;
  app().innerHTML = `
    <div class="bar">
      <button class="ib" id="back" aria-label="กลับ">←</button>
      <h1>${isNew ? 'จดสูตรใหม่' : 'แก้ไขสูตร'}</h1>
    </div>
    <div class="wrap">
      <div class="sec"><h3><span class="no">1</span>เลือกหมวด</h3><div class="cats" id="cats"></div></div>
      <div class="sec">
        <h3><span class="no">2</span>ชื่อเมนูและรูปอาหาร</h3>
        <input class="field" id="fName" placeholder="ชื่อเมนู เช่น ตำไหลบัวกุ้งสด" value="${esc(S.draft.name)}">
        <label class="lb">รูปอาหาร</label>
        <div class="photo-pick" id="mainPhoto"></div>
        <label class="lb">สำหรับ (ไม่บังคับ)</label>
        <input class="field" id="fServ" placeholder="เช่น 1 จาน, 2 ที่, 12 ชิ้น" value="${esc(S.draft.servings)}">
      </div>
      <div class="sec">
        <h3><span class="no">3</span>วัตถุดิบ</h3>
        <div id="ings"></div>
        <button class="btn soft block" id="addIng">＋ เพิ่มวัตถุดิบ</button>
      </div>
      <div class="sec">
        <h3><span class="no">4</span>ขั้นตอนการทำ (SOP)</h3>
        <div id="steps"></div>
        <button class="btn soft block" id="addStep">＋ เพิ่มขั้นตอน</button>
        <p style="font-size:13px;color:var(--muted);margin:10px 0 0">ยังไม่มีรูปก็บันทึกได้ แล้วค่อยเพิ่มรูปทีหลังในหน้าวิธีทำ</p>
      </div>
      <div class="sec">
        <h3>📝 หมายเหตุ / เคล็ดลับ</h3>
        <textarea class="field" id="fNote" rows="3" placeholder="เช่น เก็บในตู้เย็นได้ 3 วัน">${esc(S.draft.note)}</textarea>
      </div>
      ${isNew ? '' : `<button class="btn danger block" id="delRecipe">🗑️ ลบสูตรนี้</button>`}
    </div>
    <div class="savebar"><button class="btn" id="save">💾 บันทึกสูตร</button></div>`;

  renderCats(); renderMainPhoto(); renderIngs(); renderSteps();
  $('#fName').oninput = e => S.draft.name = e.target.value;
  $('#fServ').oninput = e => S.draft.servings = e.target.value;
  $('#fNote').oninput = e => S.draft.note = e.target.value;
  $('#addIng').onclick = () => {
    S.draft.ingredients.push({ name: '', qty: '', unit: '', note: '' });
    renderIngs();
    const ins = document.querySelectorAll('#ings [data-iname]'); ins[ins.length - 1].focus();
  };
  $('#addStep').onclick = () => {
    S.draft.steps.push({ text: '', photo: '' });
    renderSteps();
    const ts = document.querySelectorAll('#steps textarea'); ts[ts.length - 1].focus();
  };
  $('#back').onclick = () => history.length > 1 ? history.back() : go('#/');
  $('#save').onclick = doSave;
  const del = $('#delRecipe');
  if (del) del.onclick = async () => {
    if (!await confirmBox(`ลบ “${r.name}” ใช่ไหม? ลบแล้วกู้คืนไม่ได้`, 'ลบสูตร')) return;
    await DB.del('recipes', r.id);
    S.recipes = S.recipes.filter(x => x.id !== r.id);
    toast('ลบแล้ว'); go('#/');
  };
}

function renderCats() {
  $('#cats').innerHTML = CATS.map(c => `<button class="cat ${S.draft.category === c.id ? 'on' : ''}" data-c="${c.id}"><span>${c.icon}</span>${c.name}</button>`).join('');
  $('#cats').querySelectorAll('[data-c]').forEach(b => b.onclick = () => { S.draft.category = b.dataset.c; renderCats(); });
}
function renderMainPhoto() {
  const d = S.draft;
  $('#mainPhoto').innerHTML = `<div class="thumb">${d.photo ? `<img src="${d.photo}" alt="">` : '🍽️'}</div>
    <div style="display:flex;flex-direction:column;gap:6px">
      <button class="small-btn" id="mpPick">📷 ${d.photo ? 'เปลี่ยนรูป' : 'เลือกรูป / ถ่ายรูป'}</button>
      ${d.photo ? `<button class="small-btn" style="color:var(--danger);background:#FBEAE7" id="mpDel">ลบรูป</button>` : ''}
    </div>`;
  $('#mpPick').onclick = async () => { const i = await pickImage(); if (i) { d.photo = i; renderMainPhoto(); } };
  const del = $('#mpDel'); if (del) del.onclick = () => { d.photo = ''; renderMainPhoto(); };
}

/* --- วัตถุดิบ --- */
function similarExisting(name) {
  const n = name.trim(); if (!n) return null;
  if (S.ingDict.some(x => norm(x) === norm(n))) return { exact: true };
  const cands = S.ingDict.map(x => ({ x, s: fuzzy(n, x) })).filter(o => o.s >= 0.5).sort((a, b) => b.s - a.s);
  return { exact: false, list: cands.slice(0, 3).map(o => o.x) };
}
function ingHintHTML(i) {
  const g = S.draft.ingredients[i];
  const sim = similarExisting(g.name);
  if (!sim || sim.exact) return '';
  if (sim.list.length) return `<div class="hint">ชื่อใกล้เคียงที่เคยใช้: ${sim.list.map(x => `<button data-use="${i}" data-v="${esc(x)}">${esc(x)}</button>`).join(', ')} — หรือใช้ชื่อใหม่นี้ก็ได้</div>`;
  return `<div class="hint new">✨ วัตถุดิบใหม่ — จะจำชื่อนี้ไว้ให้เลือกครั้งต่อไป</div>`;
}
function renderIngs() {
  const box = $('#ings');
  box.innerHTML = S.draft.ingredients.map((g, i) => `
    <div class="ing-row" data-row="${i}">
      <div class="top">
        <span class="idx">${i + 1}</span>
        <input class="field" data-iname="${i}" placeholder="ชื่อวัตถุดิบ" value="${esc(g.name)}" autocomplete="off">
        <button class="mini" data-up="${i}" aria-label="เลื่อนขึ้น" ${i === 0 ? 'style="visibility:hidden"' : ''}>↑</button>
        <button class="mini del" data-idel="${i}" aria-label="ลบ">✕</button>
      </div>
      <div class="qty-row">
        <input class="field q" data-iqty="${i}" placeholder="ปริมาณ" value="${esc(g.qty)}" inputmode="decimal" autocomplete="off">
        <input class="field u" data-iunit="${i}" placeholder="หน่วย" value="${esc(g.unit)}" autocomplete="off">
      </div>
      <div data-hint="${i}">${ingHintHTML(i)}</div>
      ${g.note || g._showNote ? `<input class="field notein" data-inote="${i}" placeholder="หมายเหตุ เช่น = 3 กรัม, หั่นเต๋า" value="${esc(g.note)}">`
                              : `<button class="notelink" data-shownote="${i}">＋ หมายเหตุ (เช่น = 3 กรัม, หั่นเต๋า)</button>`}
    </div>`).join('');

  box.querySelectorAll('[data-iname]').forEach(inp => {
    const i = +inp.dataset.iname;
    inp.addEventListener('input', () => { S.draft.ingredients[i].name = inp.value; showAC(inp, 'ing', i); });
    inp.addEventListener('focus', () => showAC(inp, 'ing', i));
    inp.addEventListener('blur', () => setTimeout(() => { updateHint(i); }, 150));
  });
  box.querySelectorAll('[data-iqty]').forEach(inp => inp.addEventListener('input', () => S.draft.ingredients[+inp.dataset.iqty].qty = inp.value));
  box.querySelectorAll('[data-iunit]').forEach(inp => {
    const i = +inp.dataset.iunit;
    inp.addEventListener('input', () => { S.draft.ingredients[i].unit = inp.value; showAC(inp, 'unit', i); });
    inp.addEventListener('focus', () => showAC(inp, 'unit', i));
  });
  box.querySelectorAll('[data-inote]').forEach(inp => inp.addEventListener('input', () => S.draft.ingredients[+inp.dataset.inote].note = inp.value));
  box.querySelectorAll('[data-shownote]').forEach(b => b.onclick = () => {
    const i = +b.dataset.shownote; S.draft.ingredients[i]._showNote = true; renderIngs();
    $(`[data-inote="${i}"]`).focus();
  });
  box.querySelectorAll('[data-idel]').forEach(b => b.onclick = () => {
    S.draft.ingredients.splice(+b.dataset.idel, 1);
    if (!S.draft.ingredients.length) S.draft.ingredients.push({ name: '', qty: '', unit: '', note: '' });
    renderIngs();
  });
  box.querySelectorAll('[data-up]').forEach(b => b.onclick = () => {
    const i = +b.dataset.up, a = S.draft.ingredients;[a[i - 1], a[i]] = [a[i], a[i - 1]]; renderIngs();
  });
  bindHintButtons(box);
}
function updateHint(i) {
  const h = $(`[data-hint="${i}"]`); if (!h) return;
  h.innerHTML = ingHintHTML(i); bindHintButtons(h);
}
function bindHintButtons(root) {
  root.querySelectorAll('[data-use]').forEach(b => b.onclick = () => {
    const i = +b.dataset.use; S.draft.ingredients[i].name = b.dataset.v;
    const inp = $(`[data-iname="${i}"]`); if (inp) inp.value = b.dataset.v;
    updateHint(i);
  });
}

/* --- autocomplete --- */
let acState = null;
function showAC(inp, kind, i) {
  const v = inp.value.trim();
  const src = kind === 'ing' ? S.ingDict : S.units;
  let list;
  if (!v) list = kind === 'unit' ? src.slice(0, 12) : [];
  else list = src.map(x => ({ x, s: fuzzy(v, x) })).filter(o => o.s >= 0.45 && norm(o.x) !== norm(v)).sort((a, b) => b.s - a.s).slice(0, 7).map(o => o.x);
  if (!list.length) return hideAC();
  const ac = $('#ac');
  ac.innerHTML = `<div class="hd">${kind === 'ing' ? 'วัตถุดิบที่เคยใช้ — แตะเพื่อเลือก' : 'หน่วย'}</div>` +
    list.map(x => `<button class="it" data-v="${esc(x)}">${highlight(x, v)}${kind === 'ing' ? `<small>${usageCount(x)} เมนู</small>` : ''}</button>`).join('');
  const r = inp.getBoundingClientRect();
  ac.style.left = (r.left + window.scrollX) + 'px';
  ac.style.top = (r.bottom + window.scrollY + 4) + 'px';
  ac.style.width = Math.max(r.width, 180) + 'px';
  ac.style.display = 'block';
  acState = { inp, kind, i };
  ac.querySelectorAll('.it').forEach(b => {
    b.addEventListener('pointerdown', e => e.preventDefault()); // กันช่องหลุดโฟกัส
    b.onclick = () => {
      const val = b.dataset.v;
      inp.value = val;
      if (kind === 'ing') { S.draft.ingredients[i].name = val; updateHint(i); const q = $(`[data-iqty="${i}"]`); q && q.focus(); }
      else { S.draft.ingredients[i].unit = val; inp.blur(); }
      hideAC();
    };
  });
}
function hideAC() { const ac = $('#ac'); if (ac) ac.style.display = 'none'; acState = null; }
document.addEventListener('focusout', () => setTimeout(() => {
  if (acState && document.activeElement !== acState.inp) hideAC();
}, 120));

/* --- ขั้นตอน --- */
function renderSteps() {
  const box = $('#steps');
  box.innerHTML = S.draft.steps.map((s, i) => `
    <div class="step-row">
      <span class="sno">${i + 1}</span>
      <div class="sbody">
        <textarea class="field" data-stext="${i}" placeholder="อธิบายขั้นตอนที่ ${i + 1}">${esc(s.text)}</textarea>
        <div class="sph">
          <div class="thumb">${s.photo ? `<img src="${s.photo}" alt="">` : '📷'}</div>
          <button class="small-btn" data-spick="${i}">${s.photo ? 'เปลี่ยนรูป' : 'ใส่รูป'}</button>
          ${s.photo ? `<button class="small-btn" style="color:var(--danger);background:#FBEAE7" data-sdelph="${i}">ลบรูป</button>` : ''}
        </div>
      </div>
      <div class="ctrls">
        <button class="mini" data-sup="${i}" ${i === 0 ? 'style="visibility:hidden"' : ''} aria-label="เลื่อนขึ้น">↑</button>
        <button class="mini" data-sdown="${i}" ${i === S.draft.steps.length - 1 ? 'style="visibility:hidden"' : ''} aria-label="เลื่อนลง">↓</button>
        <button class="mini del" data-sdel="${i}" aria-label="ลบ">✕</button>
      </div>
    </div>`).join('');
  const st = S.draft.steps;
  box.querySelectorAll('[data-stext]').forEach(t => t.addEventListener('input', () => st[+t.dataset.stext].text = t.value));
  box.querySelectorAll('[data-spick]').forEach(b => b.onclick = async () => { const im = await pickImage(); if (im) { st[+b.dataset.spick].photo = im; renderSteps(); } });
  box.querySelectorAll('[data-sdelph]').forEach(b => b.onclick = () => { st[+b.dataset.sdelph].photo = ''; renderSteps(); });
  box.querySelectorAll('[data-sup]').forEach(b => b.onclick = () => { const i = +b.dataset.sup;[st[i - 1], st[i]] = [st[i], st[i - 1]]; renderSteps(); });
  box.querySelectorAll('[data-sdown]').forEach(b => b.onclick = () => { const i = +b.dataset.sdown;[st[i + 1], st[i]] = [st[i], st[i + 1]]; renderSteps(); });
  box.querySelectorAll('[data-sdel]').forEach(b => b.onclick = async () => {
    const i = +b.dataset.sdel;
    if ((st[i].text.trim() || st[i].photo) && !await confirmBox(`ลบขั้นตอนที่ ${i + 1}?`, 'ลบ')) return;
    st.splice(i, 1); if (!st.length) st.push({ text: '', photo: '' }); renderSteps();
  });
}

async function doSave() {
  const d = S.draft;
  d.name = d.name.trim();
  if (!d.category) { toast('กรุณาเลือกหมวดก่อน (ข้อ 1)'); $('#cats').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
  if (!d.name) { toast('กรุณาใส่ชื่อเมนู'); $('#fName').focus(); return; }
  d.ingredients = d.ingredients.filter(g => g.name.trim()).map(g => ({ name: g.name.trim(), qty: String(g.qty || '').trim(), unit: (g.unit || '').trim(), note: (g.note || '').trim() }));
  d.steps = d.steps.filter(s => s.text.trim() || s.photo).map(s => ({ text: s.text.trim(), photo: s.photo || '' }));
  await saveRecipe(d);
  toast('บันทึกแล้ว ✅');
  history.replaceState(null, '', '#/');
  go(`#/r/${d.id}`);
}

/* ================= PDF ================= */
function pdfMenu(r) {
  sheet(`<h3>📄 ส่งออก PDF</h3>
    <p>${esc(r.name)}</p>
    <button class="btn block" data-m="all">ทั้งสูตร (วัตถุดิบ + ขั้นตอน)</button>
    <button class="btn ghost block" data-m="sop">เฉพาะขั้นตอน SOP</button>
    <div style="display:flex;gap:8px;align-items:center;justify-content:center;margin-top:4px;font-size:14px;color:var(--muted)">
      ขั้นตอนต่อแถว: <div class="seg" id="pdfCols"><button data-pc="3">3</button><button data-pc="4" class="on">4</button></div>
    </div>`, (sc, close) => {
    let pc = 4;
    sc.querySelectorAll('[data-pc]').forEach(b => b.onclick = () => { pc = +b.dataset.pc; sc.querySelectorAll('[data-pc]').forEach(x => x.classList.toggle('on', x === b)); });
    sc.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { close(); exportPDF(r, b.dataset.m, pc); });
  });
}

// html2canvas ตัดบรรทัดภาษาไทยไม่เป็น → ใส่จุดตัดคำ (zero-width space) ให้ก่อน
const SEG = window.Intl && Intl.Segmenter ? new Intl.Segmenter('th', { granularity: 'word' }) : null;
function tb(s) {
  s = String(s ?? '');
  const out = SEG ? [...SEG.segment(s)].map(x => x.segment).join('\u200B') : s;
  return esc(out);
}
function buildPdfHTML(r, mode, cols) {
  const c = catOf(r.category);
  const colors = { savory: '#D9622B', bakery: '#B7791F', drink: '#2B7A9E', salad: '#4E8F5A' };
  const head = sub => `<div class="phead"><img src="icon-192.png" alt=""><div class="t">${esc(sub)}</div><span class="c" style="background:${colors[c.id]}">${c.name}</span></div>`;
  let html = '';
  if (mode === 'all') {
    html += `<div class="pg">${head(r.name)}
      <h4>วัตถุดิบการทำ${esc(r.name)}${r.servings ? ` <span style="color:#777;font-weight:400;font-size:14px">(สำหรับ ${esc(r.servings)})</span>` : ''}</h4>
      <table><tr><th style="width:8%">#</th><th>วัตถุดิบ</th><th>ปริมาณ</th></tr>
      ${r.ingredients.map((g, i) => `<tr><td style="text-align:center">${i + 1}</td><td>${tb(g.name)}</td><td class="qq">${esc(fmtQty(g))}${g.note ? ` <span style="color:#777">(${esc(g.note)})</span>` : ''}</td></tr>`).join('')}
      </table>
      ${r.photo ? `<div class="pimg"><h4 style="text-align:center">รูปอาหาร</h4><img src="${r.photo}"></div>` : ''}
      ${r.note ? `<div class="pnote">📝 ${tb(r.note)}</div>` : ''}
    </div>`;
  }
  if (r.steps.length) {
    const rows = [];
    for (let i = 0; i < r.steps.length; i += cols) rows.push(r.steps.slice(i, i + cols).map((s, k) => ({ s, n: i + k + 1 })));
    html += `<div class="pg ${mode === 'all' ? 'brk' : ''}">${head(r.name)}
      <h4>ขั้นตอนการทำ${esc(r.name)}</h4>
      <table style="table-layout:fixed">
      ${rows.map(row => `<tr style="page-break-inside:avoid">${Array.from({ length: cols }, (_, k) => {
        const o = row[k];
        if (!o) return `<td style="vertical-align:top"></td>`;
        return `<td style="vertical-align:top;padding:6px">
          <div class="scell" style="border:0;padding:0"><div class="im">${o.s.photo ? `<img src="${o.s.photo}">` : 'ไม่มีรูป'}</div>
          <div class="tx"><b>${o.n}.</b> ${tb(o.s.text)}</div></div></td>`;
      }).join('')}</tr>`).join('')}
      </table></div>`;
  }
  return `<div class="pdf">${html}</div>`;
}

async function exportPDF(r, mode, cols) {
  if (mode === 'sop' && !r.steps.length) return toast('ยังไม่มีขั้นตอนให้ส่งออก');
  if (!window.html2pdf) return toast('ตัวสร้าง PDF ยังโหลดไม่เสร็จ ลองใหม่อีกครั้ง');
  const done = busy('กำลังสร้าง PDF…');
  const root = $('#pdfroot');
  root.innerHTML = buildPdfHTML(r, mode, cols);
  try {
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    await Promise.all([...root.querySelectorAll('img')].map(im => im.complete ? 0 : new Promise(res => { im.onload = im.onerror = res; })));
    const fname = `${r.name}${mode === 'sop' ? ' - SOP' : ''}.pdf`;
    await html2pdf().set({
      margin: [8, 0, 10, 0],
      filename: fname,
      image: { type: 'jpeg', quality: 0.92 },
      html2canvas: { scale: 2, useCORS: true, backgroundColor: '#ffffff' },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
      pagebreak: { mode: ['css', 'legacy'], avoid: 'tr' },
    }).from(root.firstElementChild).toPdf().get('pdf').then(pdf => {
      const n = pdf.internal.getNumberOfPages();
      for (let i = 1; i <= n; i++) {
        pdf.setPage(i); pdf.setFontSize(9); pdf.setTextColor(150);
        pdf.text(`${i} / ${n}`, 200, 292, { align: 'right' });
      }
    }).save();
    toast('ดาวน์โหลด PDF แล้ว');
  } catch (e) {
    console.error(e); toast('สร้าง PDF ไม่สำเร็จ');
  } finally { root.innerHTML = ''; done(); }
}

/* ================= ตั้งค่า ================= */
function viewSettings() {
  const dict = S.ingDict.slice().sort((a, b) => a.localeCompare(b, 'th'));
  app().innerHTML = `
    <div class="bar"><button class="ib" data-go="#/" aria-label="กลับ">←</button><h1>ตั้งค่า</h1></div>
    <div class="wrap">
      <div class="sec">
        <h3>💾 สำรองข้อมูล</h3>
        <p style="font-size:14px;color:var(--muted);margin:0 0 10px;line-height:1.6">สูตรและรูปทั้งหมดเก็บอยู่ในเครื่องนี้ ควรกดสำรองเป็นไฟล์ไว้บ้าง เผื่อเปลี่ยนมือถือหรือล้างข้อมูลเบราว์เซอร์</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn" id="bk">⬇️ สำรองเป็นไฟล์</button>
          <button class="btn ghost" id="rs">⬆️ นำเข้าจากไฟล์</button>
        </div>
      </div>
      <div class="sec">
        <h3>🧺 รายชื่อวัตถุดิบที่จำไว้ (${dict.length})</h3>
        <p style="font-size:14px;color:var(--muted);margin:0 0 6px">แก้ชื่อที่นี่จะเปลี่ยนในทุกสูตรที่ใช้ชื่อนั้น ถ้าแก้ให้ตรงกับชื่อที่มีอยู่แล้วจะรวมเป็นชื่อเดียวกัน</p>
        ${dict.length ? dict.map(x => `<div class="list-item"><div class="grow">${esc(x)} <span class="cnt">· ${usageCount(x)} เมนู</span></div>
          <button class="mini" data-ren="${esc(x)}" aria-label="แก้ชื่อ">✏️</button>
          <button class="mini del" data-rm="${esc(x)}" aria-label="ลบ">✕</button></div>`).join('') : '<p class="empty" style="padding:10px">ยังไม่มี</p>'}
      </div>
      <p style="text-align:center;color:var(--muted);font-size:13px">สมุดสูตรอาหาร · ${S.recipes.length} สูตร</p>
    </div>`;
  $('#bk').onclick = backup;
  $('#rs').onclick = restore;
  app().querySelectorAll('[data-ren]').forEach(b => b.onclick = () => renameIng(b.dataset.ren));
  app().querySelectorAll('[data-rm]').forEach(b => b.onclick = async () => {
    const x = b.dataset.rm, n = usageCount(x);
    if (!await confirmBox(n ? `ลบ “${x}” ออกจากรายชื่อ? (สูตรที่ใช้อยู่ ${n} เมนูจะไม่ถูกลบ)` : `ลบ “${x}” ออกจากรายชื่อ?`, 'ลบ')) return;
    S.ingDict = S.ingDict.filter(y => y !== x); await DB.setMeta('ingDict', S.ingDict); viewSettings();
  });
}
function renameIng(old) {
  sheet(`<h3>แก้ชื่อวัตถุดิบ</h3><input class="field" id="rn" value="${esc(old)}">
    <button class="btn block" id="rnOk">บันทึก</button><button class="btn ghost block" id="rnNo">ยกเลิก</button>`, (sc, close) => {
    sc.querySelector('#rnNo').onclick = close;
    sc.querySelector('#rnOk').onclick = async () => {
      const nv = sc.querySelector('#rn').value.trim(); if (!nv) return;
      close();
      for (const r of S.recipes) {
        let ch = false;
        r.ingredients.forEach(g => { if (norm(g.name) === norm(old)) { g.name = nv; ch = true; } });
        if (ch) await DB.put('recipes', r);
      }
      S.ingDict = S.ingDict.filter(y => y !== old);
      if (!S.ingDict.some(y => norm(y) === norm(nv))) S.ingDict.push(nv);
      await DB.setMeta('ingDict', S.ingDict);
      toast('เปลี่ยนชื่อแล้ว'); viewSettings();
    };
  });
}
function backup() {
  const data = { app: 'recipe-book', version: 1, exportedAt: new Date().toISOString(), recipes: S.recipes, ingDict: S.ingDict, units: S.units };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  const d = new Date();
  a.href = URL.createObjectURL(blob);
  a.download = `สูตรอาหาร-สำรอง-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('ดาวน์โหลดไฟล์สำรองแล้ว');
}
function restore() {
  const inp = $('#jsonpick'); inp.value = '';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (!Array.isArray(data.recipes)) throw 0;
      if (!await confirmBox(`นำเข้า ${data.recipes.length} สูตร? (สูตรเดิมที่ซ้ำจะถูกแทนที่ด้วยในไฟล์)`, 'นำเข้า', false)) return;
      for (const r of data.recipes) await DB.put('recipes', r);
      const mergedI = [...S.ingDict]; (data.ingDict || []).forEach(x => { if (!mergedI.some(y => norm(y) === norm(x))) mergedI.push(x); });
      const mergedU = [...S.units]; (data.units || []).forEach(x => { if (!mergedU.some(y => norm(y) === norm(x))) mergedU.push(x); });
      await DB.setMeta('ingDict', mergedI); await DB.setMeta('units', mergedU);
      await loadAll(); toast('นำเข้าเรียบร้อย'); go('#/');
    } catch (e) { toast('ไฟล์ไม่ถูกต้อง'); }
  };
  inp.click();
}

/* ---------- ตัวอย่างสูตรตอนเปิดครั้งแรก ---------- */
async function seed() {
  if (await DB.getMeta('seeded', false)) return;
  const I = (name, qty = '', unit = '', note = '') => ({ name, qty, unit, note });
  const samples = [
    {
      id: uid(), name: 'ตำไหลบัวกุ้งสด', category: 'savory', photo: '', servings: '1 จาน', note: '',
      ingredients: [
        I('กระเทียมไทยกลีบเล็ก', '4', 'ชิ้น'), I('พริกจินดาแดง', '2', 'ชิ้น'), I('พริกแห้ง', '2', 'ชิ้น'),
        I('ผงชูรส', '1', 'ช้อนชา', '= 3 กรัม'), I('น้ำตาลมะพร้าว (กุหลาบแดง)', '1', 'ช้อนชา', '= 5 กรัม'),
        I('มะเขือเทศสีดา', '6', 'ชิ้น', '= 60 กรัม'), I('น้ำปลาร้า', '40', 'มล.'), I('น้ำมะขามเปียก', '20', 'มล.'),
        I('มะนาว', '2', 'ชิ้น'), I('ไหลบัว', '1', 'แพ็ค', '= 100 กรัม'), I('กุ้งสด', '4', 'ตัว'), I('ผักชีใบเลื่อยหั่น', '2', 'กรัม'),
      ],
      steps: [], createdAt: Date.now() - 2000,
    },
    {
      id: uid(), name: 'ตำมะม่วง', category: 'savory', photo: '', servings: '1 จาน', note: '',
      ingredients: [
        I('กระเทียมไทย'), I('พริกจินดาแห้ง'), I('ผงชูรส', '1', 'ช้อนชา'), I('น้ำตาลมะพร้าว (กุหลาบแดง)', '1', 'ช้อนชา'),
        I('กะปิ', '1', 'ช้อนโต๊ะ'), I('น้ำซอสตำไทย', '40', 'มล.'), I('มะนาว', '1', 'ชิ้น'), I('เส้นมะม่วงสับ', '1', 'แพ็ค'),
        I('หอมแดงซอย', '10', 'กรัม'), I('กุ้งแห้ง', '1', 'ช้อนโต๊ะ'),
      ],
      steps: [
        'เตรียมวัตถุดิบสำหรับทำตำมะม่วง',
        'ใส่กระเทียมไทย ใส่พริกจินดาแห้งลงในครก',
        'ใส่ผงชูรส และใส่น้ำตาลมะพร้าวอย่างละ 1 ช้อนชา',
        'ใช้สากโขลกพริก กระเทียม และน้ำตาลให้ละเอียด',
        'ใส่กะปิ 1 ช้อนโต๊ะ',
        'ใส่น้ำซอสตำไทย 40 มล.',
        'บีบน้ำมะนาว 1 ชิ้น ผสมให้เข้ากัน ชิมรสชาติ',
        'ใส่เส้นมะม่วงสับที่แพ็คไว้ลงไป',
        'ใส่หอมแดงซอย 10 กรัม ใช้สากและทัพพีคลุกเคล้าส่วนผสมให้เข้ากัน (8-10 ครั้ง)',
        'ตักขึ้นใส่จาน โรยด้วยกุ้งแห้ง 1 ช้อนโต๊ะ',
        'เช็ดขอบจาน เช็คความถูกต้องหน้าตาอาหาร พร้อมเสิร์ฟ',
      ].map(text => ({ text, photo: '' })),
      createdAt: Date.now() - 1000,
    },
  ];
  for (const r of samples) await saveRecipe(r);
  await DB.setMeta('seeded', true);
}

/* ---------- start ---------- */
document.addEventListener('click', e => {
  const g = e.target.closest('[data-go]');
  if (g) { e.preventDefault(); go(g.dataset.go); }
});
window.addEventListener('scroll', () => { if (acState) showAC(acState.inp, acState.kind, acState.i); }, { passive: true });

(async function start() {
  try {
    await DB.open();
    await loadAll();
    await seed();
    await loadAll();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch (e) {
    app().innerHTML = `<div class="empty">เปิดฐานข้อมูลไม่ได้ 😢<br>${esc(e && e.message)}</div>`;
    return;
  }
  route();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
