/* Ανάλυση ήχου: κύρια μελωδία και ρυθμικά χαρακτηριστικά.
   Αν αλλάξει κάτι εδώ, αυξάνεται το ANALYSIS_VERSION και τα mp3 πρέπει να ξαναπεραστούν. */
const ANALYSIS_VERSION = 1;
const SR = 16000, WIN = 2048, NFFT = 8192, HOP = 512, REF = 55;

function makeFFT(n) {
  const cos = new Float32Array(n / 2), sin = new Float32Array(n / 2), rev = new Uint32Array(n);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(-2 * Math.PI * i / n); sin[i] = Math.sin(-2 * Math.PI * i / n); }
  const bits = Math.log2(n);
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
  return (re, im) => {
    for (let i = 0; i < n; i++) if (rev[i] > i) { const j = rev[i]; let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    for (let s = 2; s <= n; s *= 2) {
      const h = s / 2, step = n / s;
      for (let i = 0; i < n; i += s) for (let k = 0; k < h; k++) {
        const a = i + k, b = a + h, w = k * step;
        const tr = re[b] * cos[w] - im[b] * sin[w], ti = re[b] * sin[w] + im[b] * cos[w];
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  };
}

function analyze(x, progress) {
  const fft = makeFFT(NFFT), win = new Float32Array(WIN);
  for (let i = 0; i < WIN; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (WIN - 1));
  const frames = Math.max(0, Math.floor((x.length - WIN) / HOP) + 1);
  const re = new Float32Array(NFFT), im = new Float32Array(NFFT), mag = new Float32Array(2600), prev = new Float32Array(2600);
  const flux = new Float32Array(frames), energy = new Float32Array(frames), cands = new Array(frames);
  const CBIN = 10, lo = Math.floor(1200 * Math.log2(70 / REF) / CBIN), hi = Math.ceil(1200 * Math.log2(1200 / REF) / CBIN);
  const sal = new Float32Array(hi - lo + 1);
  for (let f = 0; f < frames; f++) {
    re.fill(0); im.fill(0);
    let e = 0;
    for (let i = 0; i < WIN; i++) { const v = x[f * HOP + i]; re[i] = v * win[i]; e += v * v; }
    energy[f] = Math.sqrt(e / WIN);
    fft(re, im);
    let max = 0, fl = 0;
    for (let k = 0; k < mag.length; k++) {
      mag[k] = Math.hypot(re[k], im[k]); if (mag[k] > max) max = mag[k];
      const l = Math.log1p(10 * mag[k]); if (f && l > prev[k]) fl += l - prev[k]; prev[k] = l;
    }
    flux[f] = fl;
    let peaks = [];
    for (let k = 25; k < mag.length - 1; k++) {
      if (mag[k] > mag[k - 1] && mag[k] >= mag[k + 1] && mag[k] > max * 0.02) {
        const a = Math.log(mag[k - 1] + 1e-9), b = Math.log(mag[k] + 1e-9), c = Math.log(mag[k + 1] + 1e-9);
        const d = 0.5 * (a - c) / (a - 2 * b + c || 1);
        peaks.push([(k + d) * SR / NFFT, mag[k]]);
      }
    }
    peaks = peaks.sort((p, q) => q[1] - p[1]).slice(0, 30);
    sal.fill(0);
    for (const [fr, a] of peaks) for (let h = 1; h <= 8; h++) {
      const c = 1200 * Math.log2(fr / h / REF) / CBIN - lo;
      if (c < 0 || c > sal.length - 1) continue;
      const w = Math.sqrt(a) * Math.pow(0.8, h - 1), m = Math.round(c);
      for (let j = m - 3; j <= m + 3; j++) if (j >= 0 && j < sal.length) sal[j] += w * Math.exp(-0.5 * ((j - c) / 1.5) ** 2);
    }
    const local = [];
    for (let j = 1; j < sal.length - 1; j++) if (sal[j] > sal[j - 1] && sal[j] >= sal[j + 1]) local.push(j);
    local.sort((p, q) => sal[q] - sal[p]);
    const top = local.length ? sal[local[0]] : 1;
    cands[f] = local.slice(0, 5).map(j => {
      const c0 = (j + lo) * CBIN, f0 = REF * Math.pow(2, c0 / 1200);
      let num = 0, den = 0;
      for (const [fr, a] of peaks) {
        const h = Math.round(fr / f0); if (h < 1 || h > 8) continue;
        const c = 1200 * Math.log2(fr / h / REF); if (Math.abs(c - c0) > 35) continue;
        const w = Math.sqrt(a) * Math.pow(0.8, h - 1); num += w * c; den += w;
      }
      return [den ? num / den : c0, sal[j] / top];
    });
    if (progress && f % 300 === 0) progress(f / frames);
  }
  // Συνέχεια μελωδίας (Viterbi): προτιμά ισχυρούς υποψήφιους χωρίς απότομα πηδήματα.
  let score = [], back = [];
  for (let f = 0; f < frames; f++) {
    const cur = [], bk = [];
    for (const [c, s] of cands[f]) {
      let best = 0, bi = -1;
      if (f) { best = -1e9; cands[f - 1].forEach(([pc], i) => { const v = score[i] - Math.min(0.9, Math.abs(c - pc) / 800); if (v > best) { best = v; bi = i; } }); if (bi < 0) best = 0; }
      cur.push(best + s); bk.push(bi);
    }
    score = cur; back.push(bk);
  }
  const contour = new Array(frames).fill(0);
  let idx = score.indexOf(Math.max(...score));
  const sorted = Array.from(energy).sort((a, b) => a - b), gate = Math.max(0.003, sorted[Math.floor(frames * 0.95)] * 0.08 || 0);
  for (let f = frames - 1; f >= 0; f--) {
    if (idx < 0 || !cands[f][idx]) idx = cands[f].length ? 0 : -1;
    if (idx >= 0 && energy[f] > gate) contour[f] = Math.max(1, Math.round(cands[f][idx][0]));
    idx = idx >= 0 ? back[f][idx] : -1;
  }
  return { contour: contour.filter((_, i) => i % 2 === 0), hopSec: 2 * HOP / SR, rhythm: rhythmFeatures(flux), analysisVersion: ANALYSIS_VERSION };
}

function rhythmFeatures(flux) {
  const n = flux.length, fps = SR / HOP, env = new Float32Array(n), r = Math.round(fps / 2);
  for (let i = 0; i < n; i++) { let s = 0, c = 0; for (let j = Math.max(0, i - r); j < Math.min(n, i + r); j++) { s += flux[j]; c++; } env[i] = Math.max(0, flux[i] - s / c); }
  const max = Math.min(n - 1, Math.ceil(6.1 * fps)), ac = new Float32Array(max + 1);
  for (let l = 0; l <= max; l++) { let s = 0; for (let i = 0; i + l < n; i++) s += env[i] * env[i + l]; ac[l] = s / (n - l); }
  const a0 = ac[0] || 1; for (let l = 0; l <= max; l++) ac[l] /= a0;
  const at = l => { if (l >= max) return 0; const i = Math.floor(l); return ac[i] + (ac[i + 1] - ac[i]) * (l - i); };
  const vec = []; for (let i = 0; i < 64; i++) vec.push(+at(0.15 * Math.pow(40, i / 63) * fps).toFixed(4));
  let best = 0, bl = 0, pulse = 0;
  for (let l = Math.floor(0.25 * fps); l <= Math.min(max - 1, Math.ceil(1.5 * fps)); l++) {
    if (!(ac[l] >= ac[l - 1] && ac[l] >= ac[l + 1])) continue;
    const bpm = 60 * fps / l, v = ac[l] * Math.exp(-0.5 * (Math.log2(bpm / 110) / 0.9) ** 2);
    if (v > best) { const a = ac[l - 1], b = ac[l], c = ac[l + 1]; best = v; bl = l + 0.5 * (a - c) / (a - 2 * b + c || 1); pulse = b; }
  }
  return { ac: vec, tempo: bl ? Math.round(60 * fps / bl) : 0, pulse: +pulse.toFixed(3) };
}

if (typeof self !== 'undefined') self.onmessage = e => {
  try { self.postMessage({ result: analyze(e.data, p => self.postMessage({ progress: p })) }); }
  catch (err) { self.postMessage({ error: String(err) }); }
};
if (typeof module !== 'undefined') module.exports = { analyze };
