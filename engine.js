/* Εκπαίδευση και ταξινόμηση. Δουλεύει μόνο με τα αποθηκευμένα δεδομένα, όχι με τα mp3. */
const Engine = (() => {
  const COMMA = 1200 / 53, BINS = 159; // 3 υποδιαιρέσεις ανά κόμμα
  const mod = (a, n) => ((a % n) + n) % n;

  function hist(cents, tonic, sigmaCommas) {
    const raw = new Float32Array(BINS);
    for (const c of cents) raw[Math.round(mod(c - tonic, 1200) / 1200 * BINS) % BINS]++;
    const s = Math.max(0.3, sigmaCommas * 3), r = Math.ceil(3 * s), out = new Float32Array(BINS);
    let sum = 0;
    for (let i = 0; i < BINS; i++) { if (!raw[i]) continue; for (let d = -r; d <= r; d++) { const v = raw[i] * Math.exp(-0.5 * (d / s) ** 2); out[mod(i + d, BINS)] += v; sum += v; } }
    if (sum) for (let i = 0; i < BINS; i++) out[i] /= sum;
    return Array.from(out, v => +v.toFixed(5));
  }

  function features(contour, tonic, cfg) {
    const v = contour.filter(c => c > 0);
    if (v.length < 20) return null;
    const n = v.length, k = Math.max(20, Math.floor(n * 0.15)), s = cfg.smoothingCommas;
    const reg = [0, 1, 2, 3].map(q => { const p = v.slice(Math.floor(q * n / 4), Math.floor((q + 1) * n / 4)); const m = p.slice().sort((a, b) => a - b)[p.length >> 1]; return +((m - tonic) / 1200).toFixed(3); });
    return { h: hist(v, tonic, s), s: hist(v.slice(0, k), tonic, s), e: hist(v.slice(-k), tonic, s), r: reg };
  }

  // Σταθερές νότες: τμήματα τουλάχιστον ~0,4 δευτ. γύρω από το ίδιο ύψος.
  function finalNote(contour, hop) {
    const runs = []; let cur = [], mean = 0;
    const flush = () => { if (cur.length * hop >= 0.35) runs.push(cur.slice().sort((a, b) => a - b)[cur.length >> 1]); cur = []; };
    for (const c of contour) {
      if (c > 0 && cur.length && Math.abs(c - mean) < 45) { cur.push(c); mean += (c - mean) / cur.length; }
      else { flush(); if (c > 0) { cur = [c]; mean = c; } }
    }
    flush();
    if (runs.length) return Math.round(runs[runs.length - 1]);
    const v = contour.filter(c => c > 0); return v.length ? v[v.length - 1] : 0;
  }

  function tonicCandidates(contour, hop) {
    const fin = finalNote(contour, hop), h = hist(contour.filter(c => c > 0), 0, 0.8), peaks = [];
    for (let i = 0; i < BINS; i++) if (h[i] > h[mod(i - 1, BINS)] && h[i] >= h[(i + 1) % BINS]) peaks.push([i * 1200 / BINS, h[i]]);
    peaks.sort((a, b) => b[1] - a[1]);
    const out = [{ tonic: fin, final: true }];
    for (const [pc] of peaks.slice(0, 6)) {
      const d = mod(pc - fin + 600, 1200) - 600;
      if (Math.abs(d) > 40) out.push({ tonic: Math.round(fin + d), final: false });
    }
    return out;
  }

  const bc = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.sqrt(a[i] * b[i]); return s; };
  function similarity(a, b, w) {
    const reg = Math.exp(-a.r.reduce((s, v, i) => s + Math.abs(v - b.r[i]), 0) / a.r.length * 2);
    return (w.histogram * bc(a.h, b.h) + w.start * bc(a.s, b.s) + w.ending * bc(a.e, b.e) + w.register * reg) / (w.histogram + w.start + w.ending + w.register);
  }

  const trainable = it => it.segments && it.segments.length ? true : !!it.makam && it.makam !== '__mixed';

  // Φτιάχνει το μοντέλο από τα δεδομένα.
  function train(items, config) {
    const samples = [], rhythmSamples = [];
    items.forEach((it, file) => {
      const w = it.certainty === 'πιθανό' ? config.makam.uncertainWeight : 1;
      if (trainable(it)) {
        const parts = it.segments && it.segments.length
          ? it.segments.map(g => ({ makam: g.makam, c: it.contour.slice(Math.floor(g.from / it.hopSec), Math.ceil(g.to / it.hopSec)) }))
          : [{ makam: it.makam, c: it.contour }];
        for (const p of parts) {
          const f = features(p.c, it.tonic, config.makam);
          if (f) samples.push({ file, makam: p.makam, repertoire: it.repertoire || '', w, ...f });
        }
      }
      if (it.rhythmName) rhythmSamples.push({ file, rhythm: it.rhythmName, repertoire: it.repertoire || '', w: 1, ac: it.rhythm.ac, tempo: it.rhythm.tempo });
    });
    return { analysisVersion: items[0] ? items[0].analysisVersion : 1, samples, rhythmSamples };
  }

  function classScores(sims, k) {
    const by = {};
    for (const [label, sim, w] of sims) (by[label] = by[label] || []).push([sim, w]);
    return Object.entries(by).map(([label, a]) => {
      a.sort((x, y) => y[0] - x[0]); const top = a.slice(0, k);
      const tw = top.reduce((s, x) => s + x[1], 0);
      // τα «πιθανά» δείγματα μετρούν λιγότερο
      return { label, score: top.reduce((s, x) => s + x[0] * x[1], 0) / tw + 0.01 * Math.log(Math.max(...top.map(x => x[1]))), count: a.length };
    }).sort((x, y) => y.score - x.score);
  }
  function softmax(sc, t) {
    if (!sc.length) return [];
    const e = sc.map(s => Math.exp((s.score - sc[0].score) / t)), sum = e.reduce((a, b) => a + b, 0);
    return sc.map((s, i) => ({ ...s, p: e[i] / sum }));
  }

  // Προτιμά τα δείγματα του ίδιου ρεπερτορίου, αν καλύπτουν τουλάχιστον δύο κατηγορίες.
  function pool(samples, repertoire, key) {
    if (!repertoire) return { list: samples, filtered: false };
    const f = samples.filter(s => s.repertoire === repertoire);
    return new Set(f.map(s => s[key])).size >= 2 ? { list: f, filtered: true } : { list: samples, filtered: false };
  }

  function classify(contour, hop, model, config, opts = {}) {
    const cfg = config.makam, { list, filtered } = pool(model.samples, opts.repertoire, 'makam');
    if (!list.length) return null;
    const cands = opts.tonic ? [{ tonic: opts.tonic, final: false }] : tonicCandidates(contour, hop);
    let best = null;
    for (const c of cands) {
      const f = features(contour, c.tonic, cfg); if (!f) continue;
      const sc = classScores(list.map(s => [s.makam, similarity(f, s, cfg.weights), s.w]), cfg.neighbors);
      const total = sc[0].score + (c.final ? cfg.finalNoteBonus : 0);
      if (!best || total > best.total) best = { total, tonic: c.tonic, sc };
    }
    if (!best) return null;
    return { tonic: best.tonic, probs: softmax(best.sc, cfg.temperature), similarity: best.sc[0].score, low: best.sc[0].score < cfg.minSimilarity, filtered };
  }

  function timeline(contour, hop, model, config, tonic, repertoire) {
    const cfg = config.makam, len = Math.round(cfg.segmentSeconds / hop), step = Math.round(cfg.segmentStepSeconds / hop), out = [];
    if (contour.length < len + step) return out;
    for (let i = 0; i < contour.length - len / 2; i += step) {
      const r = classify(contour.slice(i, i + len), hop, model, config, { tonic, repertoire });
      if (!r) continue;
      const from = i * hop, to = Math.min(contour.length, i + step) * hop, label = r.probs[0].label, last = out[out.length - 1];
      if (last && last.label === label) last.to = to; else out.push({ from, to, label });
    }
    return out;
  }

  function classifyRhythm(rhythm, model, config, repertoire) {
    const cfg = config.rhythm, { list } = pool(model.rhythmSamples, repertoire, 'rhythm');
    if (!list.length) return [];
    const norm = a => { const m = a.reduce((x, y) => x + y, 0) / a.length, c = a.map(v => v - m), n = Math.hypot(...c) || 1; return c.map(v => v / n); };
    const q = norm(rhythm.ac);
    return softmax(classScores(list.map(s => {
      const cos = norm(s.ac).reduce((t, v, i) => t + v * q[i], 0);
      const tempo = rhythm.tempo && s.tempo ? Math.exp(-Math.abs(Math.log2(rhythm.tempo / s.tempo)) * 2) : 0.5;
      return [s.rhythm, (1 - cfg.tempoWeight) * cos + cfg.tempoWeight * tempo, s.w];
    }), cfg.neighbors), cfg.temperature);
  }

  // Έλεγχος: κάθε κομμάτι αναγνωρίζεται από μοντέλο που δεν το έχει δει.
  async function evaluate(items, config, progress) {
    const model = train(items, config), rows = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!trainable(it) || (it.segments && it.segments.length)) continue;
      const rest = { samples: model.samples.filter(s => s.file !== i) };
      if (!rest.samples.some(s => s.makam === it.makam)) continue;
      const r = classify(it.contour, it.hopSec, rest, config);
      if (r) rows.push({ name: it.name, truth: it.makam, guess: r.probs[0].label });
      if (progress) { progress(i / items.length); await new Promise(f => setTimeout(f)); }
    }
    return rows;
  }

  return { COMMA, train, classify, classifyRhythm, timeline, evaluate, finalNote, tonicCandidates, features };
})();
if (typeof module !== 'undefined') module.exports = Engine;
