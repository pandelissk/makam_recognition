/* Περιβάλλον χρήσης. Αλλαγές εδώ δεν απαιτούν νέα εκπαίδευση. */
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const USE_ONLY = document.body.dataset.mode === 'use'; // xrisi.html: μόνο ανάλυση
let config, db, published = null, items = [], extra = { melody: [], other: [], removed: [], makam: [], rhythm: [] };

// ---------- αποθήκευση (IndexedDB) ----------
const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
async function openDB() {
  const r = indexedDB.open('makam', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('items', { keyPath: 'id' }); r.result.createObjectStore('meta'); };
  return req(r);
}
const store = (n, m = 'readonly') => db.transaction(n, m).objectStore(n);
async function saveItem(it) { await req(store('items', 'readwrite').put(it)); const i = items.findIndex(x => x.id === it.id); if (i < 0) items.push(it); else items[i] = it; }
const saveExtra = () => req(store('meta', 'readwrite').put(extra, 'extra'));

const list = name => [...new Set([...config.lists[name], ...(extra[name] || [])])].filter(v => !extra.removed.includes(name + ':' + v));
const options = (arr, sel, empty) => (empty !== undefined ? `<option value="">${empty}</option>` : '') + arr.map(v => `<option ${v === sel ? 'selected' : ''}>${esc(v)}</option>`).join('');
const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const seconds = t => t.split(':').reduce((a, b) => a * 60 + +b, 0);
const hz = c => 55 * Math.pow(2, c / 1200);
const bars = probs => probs.filter((p, i) => i === 0 || p.p >= 0.01).map(p => `<div class="bar"><div><span>${esc(p.label)}</span><span>${Math.round(p.p * 100)}%</span></div><div class="track"><div class="fill" style="width:${p.p * 100}%"></div></div></div>`).join('');

let actx;
const audioContext = () => actx || (actx = new (window.AudioContext || window.webkitAudioContext)());
function tone(c) {
  const a = audioContext(); a.resume();
  const o = a.createOscillator(), g = a.createGain();
  o.type = 'triangle'; o.frequency.value = hz(c); g.gain.value = 0.2;
  o.connect(g).connect(a.destination); o.start(); g.gain.setTargetAtTime(0, a.currentTime + 1.5, 0.1); o.stop(a.currentTime + 2);
}

async function extract(file, status) {
  status(`Διαβάζω: ${file.name}`);
  const buf = await audioContext().decodeAudioData(await file.arrayBuffer());
  const off = new OfflineAudioContext(1, Math.ceil(buf.duration * 16000), 16000);
  const src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start();
  const mono = (await off.startRendering()).getChannelData(0);
  return new Promise((ok, no) => {
    const w = new Worker('worker.js');
    w.onmessage = e => {
      if (e.data.progress !== undefined) return status(`Αναλύω: ${file.name} (${Math.round(e.data.progress * 100)}%)`);
      w.terminate(); e.data.error ? no(new Error(e.data.error)) : ok({ ...e.data.result, duration: buf.duration });
    };
    w.onerror = () => { w.terminate(); no(new Error('Η ανάλυση απέτυχε')); };
    w.postMessage(mono);
  });
}

// ---------- ανάλυση ----------
function currentModel() {
  return items.length ? { ...Engine.train(items, config), local: true } : published;
}
function refreshInfo() {
  const m = currentModel(), n = m ? new Set(m.samples.map(s => s.makam)).size : 0;
  if (USE_ONLY) return void ($('#modelInfo').textContent = n < 2 ? 'Η εφαρμογή δεν είναι ακόμα έτοιμη.' : `Αναγνωρίζει ${n} μακάμ.`);
  $('#modelInfo').textContent = !m || !m.samples.length ? 'Δεν υπάρχει ακόμα μοντέλο. Ξεκίνα από την «Εκπαίδευση».'
    : `${m.local ? 'Δεδομένα αυτής της συσκευής' : 'Δημοσιευμένο model.json'}: ${m.samples.length} δείγματα, ${n} μακάμ.${n < 2 ? ' Χρειάζονται τουλάχιστον 2 μακάμ.' : ''}`;
}

function showResult(a, rep, tonicOverride) {
  const m = currentModel(), out = $('#aResult');
  const r = m && new Set(m.samples.map(s => s.makam)).size >= 2 ? Engine.classify(a.contour, a.hopSec, m, config, { repertoire: rep, tonic: tonicOverride }) : null;
  const tonic = r ? r.tonic : tonicOverride || Engine.finalNote(a.contour, a.hopSec);
  const rh = m ? Engine.classifyRhythm(a.rhythm, m, config, rep) : [];
  let html = '<div class="card"><h2>Μακάμ</h2>';
  if (!r) html += `<p class="note">${USE_ONLY ? 'Δεν μπόρεσα να αναγνωρίσω μακάμ σε αυτό το αρχείο.' : 'Χρειάζεται εκπαίδευση με τουλάχιστον 2 μακάμ (και αρκετά καθαρή μελωδία).'}</p>`;
  else {
    if (r.low) html += '<p><b>Χαμηλή ομοιότητα:</b> μπορεί να είναι μακάμ που δεν έχω μάθει.</p>';
    html += bars(r.probs) + `<p class="note">Τα ποσοστά συγκρίνουν μόνο όσα μακάμ έχουν διδαχθεί.${rep && !r.filtered ? ' Λίγα δείγματα για το ρεπερτόριο, χρησιμοποιήθηκαν όλα.' : ''}</p>`;
    const tl = Engine.timeline(a.contour, a.hopSec, m, config, r.tonic, rep);
    if (tl.length > 1) html += '<h2>Χρονογραμμή (ενδεικτική)</h2><table>' + tl.map(s => `<tr><td>${mmss(s.from)}–${mmss(s.to)}</td><td>${esc(s.label)}</td></tr>`).join('') + '</table>';
  }
  html += `</div><div class="card"><h2>Βάση (καράρ): ${hz(tonic).toFixed(1)} Hz</h2><div class="row"><button data-d="0">▶ Άκου</button><button data-d="-1">−1 κόμμα</button><button data-d="1">+1 κόμμα</button>${Engine.tonicCandidates(a.contour, a.hopSec).slice(0, 4).map((c, i) => `<button data-t="${c.tonic}">${i ? 'Άλλη ' + i : 'Κατάληξη'}</button>`).join('')}</div><p class="note">Αν η βάση είναι λάθος, διόρθωσέ την και τα ποσοστά ξαναϋπολογίζονται.</p></div>`;
  html += '<div class="card"><h2>Ρυθμός</h2>';
  if (new Set((m ? m.rhythmSamples : []).map(s => s.rhythm)).size >= 2) {
    const top = rh[0].label;
    html += bars(rh) + `<p>Μέτρο: <b>${esc(config.lists.meter[top] || '—')}</b></p>`;
    if (top === 'ελεύθερος') html += '';
    else html += `<p>Τέμπο (εκτίμηση): <b>${a.rhythm.tempo || '—'}</b> χτύποι/λεπτό</p>`;
  } else html += `<p class="note">Για αναγνώριση ρυθμού χρειάζονται δείγματα από 2 ρυθμούς.</p><p>Τέμπο (εκτίμηση): <b>${a.rhythm.tempo || '—'}</b></p>`;
  out.innerHTML = html + '</div>';
  out.querySelectorAll('[data-d]').forEach(b => b.onclick = () => { const t = tonic + +b.dataset.d * Engine.COMMA; if (+b.dataset.d) showResult(a, rep, t); tone(t); });
  out.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { showResult(a, rep, +b.dataset.t); tone(+b.dataset.t); });
}

let analysed = null;
$('#aFile').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  audioContext();
  $('#aResult').innerHTML = '';
  try { analysed = await extract(f, t => $('#aStatus').textContent = t); $('#aStatus').textContent = f.name; showResult(analysed, $('#aRep').value); }
  catch (err) { $('#aStatus').textContent = `Δεν μπόρεσα να διαβάσω το αρχείο (${err.message}).`; }
  e.target.value = '';
};
$('#aRep').onchange = () => analysed && showResult(analysed, $('#aRep').value);

// ---------- εκπαίδευση ----------
let queue = [], qi = 0, last = {};
const idOf = f => `${f.name}|${f.size}`;
function folderMakam(f) {
  const parts = (f.webkitRelativePath || '').split('/');
  if (parts.length < 2) return '';
  const dir = parts[parts.length - 2], key = dir.toLowerCase();
  return config.lists.folderAlias[key] ?? (list('makam').includes(dir) ? dir : '');
}
function start(files) {
  queue = [...files].filter(f => /\.(mp3|wav|flac|m4a|ogg|aac)$/i.test(f.name) || f.type.startsWith('audio/'));
  qi = 0; audioContext(); nextFile();
}
$('#tFiles').onchange = e => { start(e.target.files); e.target.value = ''; };
$('#tFolder').onchange = e => { start(e.target.files); e.target.value = ''; };

async function nextFile() {
  const box = $('#form'); box.hidden = true;
  if (qi >= queue.length) { $('#tStatus').textContent = queue.length ? 'Τέλος. Κατέβασε αντίγραφο από τα «Δεδομένα».' : ''; return; }
  const f = queue[qi], old = items.find(x => x.id === idOf(f));
  try {
    const a = old && old.analysisVersion === 1 ? old : await extract(f, t => $('#tStatus').textContent = `${qi + 1}/${queue.length} · ${t}`);
    $('#tStatus').textContent = `${qi + 1}/${queue.length}${old ? ' · ήδη καταχωρημένο' : ''}`;
    showForm(f, old || { id: idOf(f), name: f.name, ...a, rhythm: a.rhythm, makam: folderMakam(f), repertoire: last.repertoire, kind: last.kind, rhythmName: '', certainty: 'σίγουρο', melody: [], other: [], segments: [], tonic: Engine.finalNote(a.contour, a.hopSec) });
  } catch (err) {
    $('#tStatus').textContent = `${f.name}: δεν διαβάστηκε (${err.message}).`;
    box.hidden = false; box.innerHTML = '<button id="skip">Επόμενο</button>'; $('#skip').onclick = () => { qi++; nextFile(); };
  }
}

function showForm(file, it) {
  const box = $('#form'); box.hidden = false;
  const mel = [...it.melody], oth = [...it.other]; let tonic = it.tonic;
  if (box.dataset.url) URL.revokeObjectURL(box.dataset.url);
  box.dataset.url = URL.createObjectURL(file);
  const makamOpts = sel => options(list('makam'), sel, '— διάλεξε —') + `<option value="__mixed" ${sel === '__mixed' ? 'selected' : ''}>πολλά (με χρόνους)</option><option value="__new">+ νέο μακάμ…</option>`;
  box.innerHTML = `<h2>${esc(it.name)}</h2><audio controls src="${box.dataset.url}"></audio>
  <label>Μακάμ (υποχρεωτικό)<select id="fMakam">${makamOpts(it.makam)}</select></label>
  <div id="segBox"><p class="note">Μετατροπίες (προαιρετικό): χρόνοι ως λεπτά:δευτερόλεπτα.</p><div id="segs"></div><button id="addSeg">+ τμήμα</button></div>
  <p class="note">Βάση (καράρ): άκου και διόρθωσε αν χρειάζεται. Είναι σημαντικό για την εκπαίδευση.</p>
  <div class="row"><button data-d="0">▶ Βάση</button><button data-d="-1">−1 κόμμα</button><button data-d="1">+1 κόμμα</button><button data-d="up">+τόνος</button><button data-d="down">−τόνος</button>${Engine.tonicCandidates(it.contour, it.hopSec).slice(1, 4).map((c, i) => `<button data-t="${c.tonic}">Άλλη ${i + 1}</button>`).join('')}<span id="hzOut"></span></div>
  <label>Ρυθμός<select id="fRhythm">${options(list('rhythm'), it.rhythmName, '—')}<option value="__new">+ νέος ρυθμός…</option></select></label>
  <label>Ρεπερτόριο<select id="fRep">${options(config.lists.repertoire, it.repertoire, '—')}</select></label>
  <label>Είδος<select id="fKind">${options(config.lists.kind, it.kind, '—')}</select></label>
  <label>Σιγουριά<select id="fCert">${options(['σίγουρο', 'πιθανό'], it.certainty)}</select></label>
  <div id="fMel"></div><div id="fOth"></div>
  <p id="fErr" role="alert"></p>
  <button id="save" class="main">Αποθήκευση και επόμενο</button> <button id="skip">Παράλειψη</button>`;
  const segRow = (g = {}) => {
    const d = document.createElement('div'); d.className = 'seg';
    d.innerHTML = `<input placeholder="από 0:00" value="${g.from !== undefined ? mmss(g.from) : ''}"><input placeholder="έως 1:30" value="${g.to !== undefined ? mmss(g.to) : ''}"><select>${options(list('makam'), g.makam, 'μακάμ')}</select><button aria-label="Διαγραφή">✕</button>`;
    d.querySelector('button').onclick = () => d.remove(); $('#segs').append(d);
  };
  it.segments.forEach(segRow);
  $('#addSeg').onclick = () => segRow();
  const sync = () => $('#segBox').hidden = $('#fMakam').value !== '__mixed';
  sync();
  const addNew = (sel, name, label) => {
    const v = (prompt(label) || '').trim();
    if (!v) { sel.value = ''; return; }
    extra[name].push(v); extra.removed = extra.removed.filter(x => x !== name + ':' + v); saveExtra();
    sel.add(new Option(v, v), 1); sel.value = v;
  };
  $('#fMakam').onchange = e => { if (e.target.value === '__new') addNew(e.target, 'makam', 'Όνομα μακάμ'); sync(); };
  $('#fRhythm').onchange = e => { if (e.target.value === '__new') addNew(e.target, 'rhythm', 'Όνομα ρυθμού'); };
  instrumentField($('#fMel'), 'melody', 'Όργανα μελωδίας (προαιρετικό)', mel);
  instrumentField($('#fOth'), 'other', 'Υπόλοιπα (προαιρετικό)', oth);
  const showHz = () => $('#hzOut').textContent = hz(tonic).toFixed(1) + ' Hz';
  showHz();
  box.querySelectorAll('[data-d],[data-t]').forEach(b => b.onclick = () => {
    const d = b.dataset.d;
    if (b.dataset.t) tonic = +b.dataset.t; else if (d === 'up') tonic += 9 * Engine.COMMA; else if (d === 'down') tonic -= 9 * Engine.COMMA; else tonic += +d * Engine.COMMA;
    showHz(); tone(tonic);
  });
  $('#skip').onclick = () => { qi++; nextFile(); };
  $('#save').onclick = async () => {
    const makam = $('#fMakam').value, segments = [];
    if (!makam) return $('#fErr').textContent = 'Διάλεξε μακάμ ή πάτα «Παράλειψη».';
    if (makam === '__mixed') for (const d of $('#segs').children) {
      const [a, b, s] = d.querySelectorAll('input,select'), from = seconds(a.value), to = seconds(b.value);
      if (!s.value || !a.value || !b.value || !(to > from)) return $('#fErr').textContent = 'Συμπλήρωσε σωστά κάθε τμήμα (από, έως, μακάμ) ή σβήσε το.';
      segments.push({ from, to, makam: s.value });
    }
    last = { repertoire: $('#fRep').value, kind: $('#fKind').value };
    await saveItem({ ...it, makam, segments, tonic: Math.round(tonic), rhythmName: $('#fRhythm').value, ...last, certainty: $('#fCert').value, melody: mel, other: oth });
    refresh(); qi++; nextFile();
  };
}

function instrumentField(el, name, title, chosen) {
  el.innerHTML = `<label>${title}<div class="row"><input list="dl-${name}" style="flex:1;min-width:0"><button type="button">Προσθήκη</button></div></label><datalist id="dl-${name}">${list(name).map(v => `<option value="${esc(v)}">`).join('')}</datalist><select aria-label="${title}: από τη λίστα" style="width:100%">${options(list(name), '', 'ή διάλεξε από τη λίστα…')}</select><div></div>`;
  const input = el.querySelector('input'), sel = el.querySelector('select'), chips = el.lastElementChild;
  const draw = () => {
    chips.innerHTML = chosen.map((v, i) => `<span class="chip">${esc(v)}<button data-i="${i}" aria-label="Αφαίρεση">✕</button></span>`).join('');
    chips.querySelectorAll('button').forEach(b => b.onclick = () => { chosen.splice(+b.dataset.i, 1); draw(); });
  };
  const add = v => {
    v = v.trim(); if (!v) return;
    if (!list(name).includes(v)) { extra[name].push(v); extra.removed = extra.removed.filter(x => x !== name + ':' + v); saveExtra(); sel.add(new Option(v, v)); }
    if (!chosen.includes(v)) chosen.push(v);
    input.value = ''; sel.value = ''; draw();
  };
  el.querySelector('button').onclick = () => add(input.value);
  input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); add(input.value); } };
  sel.onchange = () => add(sel.value);
  draw();
}

// ---------- δεδομένα ----------
function download(name, obj) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(obj)], { type: 'application/json' }));
  a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
function count(key) {
  const c = {};
  for (const it of items) for (const v of key === 'makam' ? (it.segments.length ? [...new Set(it.segments.map(s => s.makam))] : [it.makam]) : [it[key]]) if (v && v !== '__mixed') c[v] = (c[v] || 0) + 1;
  return Object.entries(c).sort((a, b) => b[1] - a[1]);
}
function refresh() {
  refreshInfo();
  $('#counts').innerHTML = `<h2>${items.length} κομμάτια</h2>` + [['makam', 'Μακάμ'], ['rhythmName', 'Ρυθμός']].map(([k, t]) => `<table><tr><th>${t}</th><th>Πλήθος</th></tr>${count(k).map(([v, n]) => `<tr><td>${esc(v)}</td><td>${n}${n < 20 ? ` <span class="note">(στόχος 20, λείπουν ${20 - n})</span>` : ''}</td></tr>`).join('')}</table>`).join('');
  $('#instr').innerHTML = [['melody', 'Μελωδίας'], ['other', 'Υπόλοιπα']].map(([n, t]) => `<p class="note">${t}</p>${list(n).map(v => `<span class="chip">${esc(v)}<button data-n="${n}" data-v="${esc(v)}" data-a="edit" aria-label="Διόρθωση">✎</button><button data-n="${n}" data-v="${esc(v)}" data-a="del" aria-label="Διαγραφή">✕</button></span>`).join('')}`).join('');
  $('#instr').querySelectorAll('button').forEach(b => b.onclick = async () => {
    const { n, v, a } = b.dataset;
    const nv = a === 'edit' ? (prompt('Νέο όνομα', v) || '').trim() : '';
    if (a === 'edit' && (!nv || nv === v)) return;
    if (a === 'del' && !confirm(`Διαγραφή «${v}» από τη λίστα;`)) return;
    extra[n] = extra[n].filter(x => x !== v); extra.removed.push(n + ':' + v);
    if (nv) { extra[n].push(nv); extra.removed = extra.removed.filter(x => x !== n + ':' + nv); for (const it of items.filter(i => i[n].includes(v))) await saveItem({ ...it, [n]: [...new Set(it[n].map(x => x === v ? nv : x))] }); }
    await saveExtra(); refresh();
  });
  $('#items').innerHTML = '<table>' + items.map((it, i) => `<tr><td>${esc(it.name)}<br><span class="note">${esc(it.makam === '__mixed' ? 'πολλά' : it.makam)} · ${esc(it.rhythmName || '—')}</span></td><td><button data-i="${i}">Διαγραφή</button></td></tr>`).join('') + '</table><p class="note">Για διόρθωση ενός κομματιού, διάλεξέ το ξανά στην «Εκπαίδευση».</p>';
  $('#items').querySelectorAll('button').forEach(b => b.onclick = async () => {
    const it = items[+b.dataset.i]; if (!confirm(`Διαγραφή: ${it.name};`)) return;
    await req(store('items', 'readwrite').delete(it.id)); items.splice(+b.dataset.i, 1); refresh();
  });
}
$('#bModel').onclick = () => {
  if (!items.length) return alert('Δεν υπάρχουν ακόμα κομμάτια.');
  const m = Engine.train(items, config);
  m.samples.forEach(s => delete s.file); m.rhythmSamples.forEach(s => delete s.file); // χωρίς τίτλους
  download('model.json', m);
};
$('#bEval').onclick = async () => {
  const out = $('#evalOut');
  const rows = await Engine.evaluate(items, config, p => out.textContent = `Έλεγχος ${Math.round(p * 100)}%`);
  if (!rows.length) return out.innerHTML = '<p class="note">Χρειάζονται τουλάχιστον 2 κομμάτια από το ίδιο μακάμ και 2 μακάμ.</p>';
  const ok = rows.filter(r => r.truth === r.guess).length, wrong = rows.filter(r => r.truth !== r.guess);
  out.innerHTML = `<p><b>Σωστά ${ok} από ${rows.length} (${Math.round(100 * ok / rows.length)}%)</b></p>` + (wrong.length ? '<table><tr><th>Κομμάτι</th><th>Σωστό</th><th>Έδωσε</th></tr>' + wrong.map(r => `<tr><td>${esc(r.name)}</td><td>${esc(r.truth)}</td><td>${esc(r.guess)}</td></tr>`).join('') + '</table>' : '');
};
$('#bExport').onclick = () => download('data.json', { items, extra });
$('#bImport').onchange = async e => {
  try {
    const d = JSON.parse(await e.target.files[0].text());
    if (!Array.isArray(d.items)) throw 0;
    for (const it of d.items) await saveItem(it);
    for (const k in extra) extra[k] = [...new Set([...extra[k], ...((d.extra || {})[k] || [])])];
    await saveExtra(); refresh(); alert(`Φορτώθηκαν ${d.items.length} κομμάτια.`);
  } catch { alert('Το αρχείο δεν είναι έγκυρο data.json.'); }
  e.target.value = '';
};

document.querySelectorAll('nav button').forEach(b => b.onclick = () => {
  document.querySelectorAll('nav button').forEach(x => x.classList.toggle('on', x === b));
  document.querySelectorAll('main>section').forEach(s => s.hidden = s.id !== b.dataset.tab);
});

(async () => {
  config = await (await fetch('config.json', { cache: 'no-cache' })).json();
  if (!USE_ONLY) {
    db = await openDB();
    items = await req(store('items').getAll());
    Object.assign(extra, await req(store('meta').get('extra')) || {});
  }
  try { const r = await fetch('model.json', { cache: 'no-cache' }); if (r.ok) published = await r.json(); } catch {}
  if (!USE_ONLY) navigator.storage && navigator.storage.persist && navigator.storage.persist();
  $('#aRep').innerHTML = options(config.lists.repertoire, '', 'όλα / δεν ξέρω');
  refresh();
})();
