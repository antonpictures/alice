// Demo: two orbs from the real orbFace.ts driver, band-only vs band+clamp.
// Imports the actual production modules (not copies) so what you see is the
// shipping code path. Audio is the corpus WAVs produced by make-corpus.sh.
import { createFaceDriver } from "../../apps/web/src/lib/orbFace";
import { octaveBands } from "../../apps/web/src/lib/live/spectrum";
import { voiceBands } from "../../apps/web/src/lib/waveOrb";
import { normalizeAligned } from "../../packages/shared/src/speech/normalize";
import { captionOnsets, placeWords, spokenWords } from "../../packages/shared/src/speech/timing";
import { mouthAt, mouthSpans, timedWords } from "../../packages/shared/src/speech/mouth";

const UTT = ["01","02","03","04","05","06","07","08"];
const LABELS = {
  "01":"hello",
  "02":"how are you",
  "03":"who would follow you",
  "04":"shush",
  "05":"puma boom boom",
  "06":"ship shape sushi",
  "07":"wow the moon moves",
  "08":"banana and apple",
};

// ---- WAV + FFT (same as oracle.ts) ----
function readWav(buf) {
  const b = new DataView(buf);
  let off = 12, rate = 0, dataOff = 0, dataSize = 0;
  while (off + 8 <= buf.byteLength) {
    const id = String.fromCharCode(b.getUint8(off), b.getUint8(off+1), b.getUint8(off+2), b.getUint8(off+3));
    const size = b.getUint32(off+4, true);
    if (id === "fmt ") rate = b.getUint32(off+12, true);
    if (id === "data") { dataOff = off+8; dataSize = size; break; }
    off += 8 + size + (size & 1);
  }
  const n = Math.floor(dataSize / 2), samples = new Float32Array(n);
  for (let i = 0; i < n; i++) samples[i] = b.getInt16(dataOff + i*2, true) / 32768;
  return { rate, samples };
}
const N = 1024, HOP_MS = 10;
const hann = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5*Math.cos(2*Math.PI*i/N));
const hannSum = hann.reduce((s,v)=>s+v,0);
function fft(re, im) {
  const n = re.length;
  for (let i=1,j=0; i<n; i++) { let bit=n>>1; for (; j&bit; bit>>=1) j^=bit; j^=bit; if (i<j){[re[i],re[j]]=[re[j],re[i]];[im[i],im[j]]=[im[j],im[i]];} }
  for (let len=2; len<=n; len<<=1) {
    const ang=(-2*Math.PI)/len, wr=Math.cos(ang), wi=Math.sin(ang);
    for (let i=0; i<n; i+=len) {
      let cr=1, ci=0;
      for (let k=0; k<len/2; k++) {
        const ar=re[i+k], ai=im[i+k];
        const br=re[i+k+len/2]*cr - im[i+k+len/2]*ci;
        const bi=re[i+k+len/2]*ci + im[i+k+len/2]*wr;
        re[i+k]=ar+br; im[i+k]=ai+bi;
        re[i+k+len/2]=ar-br; im[i+k+len/2]=ai-bi;
        const ncr=cr*wr-ci*wi; ci=cr*wi+ci*wr; cr=ncr;
      }
    }
  }
}
function spectrogram(samples, rate) {
  const frames = [];
  let peak = 0; const mags = [];
  const step = Math.round(rate*HOP_MS/1000);
  for (let at=0; at+N <= samples.length; at+=step) {
    const re=new Float64Array(N), im=new Float64Array(N);
    for (let i=0;i<N;i++) re[i]=samples[at+i]*hann[i];
    fft(re,im);
    const m=new Float64Array(N/2);
    for (let k=0;k<N/2;k++){ m[k]=(2*Math.hypot(re[k],im[k]))/hannSum; peak=Math.max(peak,m[k]); }
    mags.push(m);
  }
  const ref = peak || 1;
  for (const m of mags) {
    const bytes = new Uint8Array(m.length);
    for (let k=0;k<m.length;k++){ const db=20*Math.log10(m[k]/ref+1e-12); bytes[k]=Math.max(0,Math.min(255,Math.round((255*(db+60))/60))); }
    frames.push(bytes);
  }
  return frames;
}

// ---- state ----
let playing = false, loop = true, utt = "03", t = 0, lastTs = 0;
let frames = [], spans = [], cueList = [], cueIdx = 0;
let driver0 = createFaceDriver(()=>0.5), driver1 = createFaceDriver(()=>0.5);
const canvas0 = document.getElementById("c0"), canvas1 = document.getElementById("c1");
const ctx0 = canvas0.getContext("2d"), ctx1 = canvas1.getContext("2d");

const sel = document.getElementById("utt");
for (const u of UTT) { const o = document.createElement("option"); o.value = u; o.textContent = `${u} — ${LABELS[u]}`; sel.appendChild(o); }
sel.value = utt;
sel.addEventListener("change", () => { utt = sel.value; load(); });

async function load() {
  const url = `corpus/${utt}.wav`;
  const buf = await fetch(url).then(r=>r.arrayBuffer());
  const { rate, samples } = readWav(buf);
  frames = spectrogram(samples, rate);
  const text = await fetch(`corpus/${utt}.txt`).then(r=>r.text());
  const cues = await fetch(`corpus/${utt}.json`).then(r=>r.json());
  cueList = cues.mouthCues;
  // word onsets exactly as the app places them
  const { said, from } = normalizeAligned(text, "en");
  const words = spokenWords(text, said, from);
  const onsets = captionOnsets(text, words, placeWords(words, samples, rate));
  spans = mouthSpans(timedWords(text, onsets, (samples.length/rate)*1000));
  t = 0; driver0 = createFaceDriver(()=>0.5); driver1 = createFaceDriver(()=>0.5);
  document.getElementById("r0").innerHTML = "";
}
await load();

function drawOrb(ctx, pose, label) {
  const cx = 140, cy = 140, r = 108;
  ctx.clearRect(0,0,280,280);
  // glass
  const g = ctx.createRadialGradient(cx-20, cy-30, 10, cx, cy, r);
  g.addColorStop(0, "#2a2a40"); g.addColorStop(1, "#0a0a14");
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx,cy,r,0,Math.PI*2); ctx.fill();
  ctx.strokeStyle = "#3a3a55"; ctx.lineWidth = 1.5; ctx.stroke();
  // mouth from pose
  const open = pose.mouthOpen, width = pose.mouthWidth;
  const mw = 46 * width, mh = 6 + open * 44;
  const mx = cx - mw/2, my = cy + 26 - mh/2;
  // lips
  const lg = ctx.createLinearGradient(mx, my, mx, my+mh);
  lg.addColorStop(0, "#e8a0a0"); lg.addColorStop(1, "#a05050");
  ctx.fillStyle = lg;
  ctx.beginPath();
  ctx.ellipse(cx, my+mh/2, mw/2, mh/2, 0, 0, Math.PI*2);
  ctx.fill();
  if (open > 0.25) {
    ctx.fillStyle = "#1a0a0a";
    ctx.beginPath();
    ctx.ellipse(cx, my+mh/2, mw/2*0.85, mh/2*0.7, 0, 0, Math.PI*2);
    ctx.fill();
    // teeth
    ctx.fillStyle = "#f0f0f0";
    ctx.fillRect(cx-mw*0.3, my+2, mw*0.6, 3);
  }
  // eyes
  for (const sx of [-1,1]) {
    const ex = cx + sx*34, ey = cy-28;
    ctx.fillStyle = "#f5f5f5"; ctx.beginPath(); ctx.ellipse(ex,ey,16,12,0,0,Math.PI*2); ctx.fill();
    ctx.fillStyle = "#3a6a9a"; ctx.beginPath(); ctx.arc(ex + pose.gazeX*4, ey + pose.gazeY*3, 7, 0, Math.PI*2); ctx.fill();
    ctx.fillStyle = "#111"; ctx.beginPath(); ctx.arc(ex + pose.gazeX*4, ey + pose.gazeY*3, 3.5, 0, Math.PI*2); ctx.fill();
  }
  // brows
  ctx.strokeStyle = "#3a2a1a"; ctx.lineWidth = 2;
  for (const sx of [-1,1]) {
    const bx = cx + sx*34, by = cy-46;
    ctx.beginPath();
    ctx.moveTo(bx-14, by - pose.browRaise*4 + sx*pose.browTilt*4);
    ctx.lineTo(bx+14, by - pose.browRaise*4 - sx*pose.browTilt*4);
    ctx.stroke();
  }
}

function classifyClamp(ms, pose, clamped) {
  // which rule is active?
  const span = spans.find(s => ms >= s.startMs && ms < s.endMs);
  if (!span) return { active:false, label:"none (band driver)" };
  const w = (span.word || "").trim();
  if (clamped.mouthOpen < pose.mouthOpen - 1e-9) return { active:true, label:`vowel-less closure (${w})`, kind:"close" };
  if (clamped.mouthWidth > pose.mouthWidth + 1e-9) return { active:true, label:`sibilant spread (${w})`, kind:"width" };
  if (clamped.mouthWidth < pose.mouthWidth - 1e-9) return { active:true, label:`round/pucker (${w})`, kind:"width" };
  if (clamped.mouthOpen > pose.mouthOpen + 1e-9) return { active:true, label:`open-vowel floor (${w})`, kind:"close" };
  return { active:false, label:`in bounds (${w})`, kind:"none" };
}

function step(ts) {
  if (!lastTs) lastTs = ts;
  const dt = Math.min(0.05, (ts - lastTs)/1000); lastTs = ts;
  if (playing) {
    t += dt * 1000;
    if (t >= frames.length*HOP_MS) { if (loop) t = 0; else { playing = false; } }
  }
  const i = Math.min(frames.length-1, Math.max(0, Math.floor(t/HOP_MS)));
  const bytes = frames[i];
  const b5 = octaveBands(bytes, 5);
  const bands = voiceBands(b5, b5.reduce((s,v)=>s+v,0)/b5.length);
  const ms = t + HOP_MS/2;
  const pose0 = driver0.pose({ dt: HOP_MS/1000, low: bands.low, mid: bands.mid, high: bands.high, all: bands.all, state: "speaking", mood: null, reduced: false });
  const clamped = mouthAt(spans, ms, pose0);
  const pose1 = clamped; // clamp applied
  // keep driver1's internal state in sync by running it too (same bands) then overwrite mouth
  const p1raw = driver1.pose({ dt: HOP_MS/1000, low: bands.low, mid: bands.mid, high: bands.high, all: bands.all, state: "speaking", mood: null, reduced: false });
  const pose1final = { ...p1raw, mouthOpen: clamped.mouthOpen, mouthWidth: clamped.mouthWidth };
  drawOrb(ctx0, pose0, "band");
  drawOrb(ctx1, pose1final, "clamp");
  const cue = cueList.find(c => ms >= c.start*1000 && ms < c.end*1000)?.value ?? "X";
  const info = classifyClamp(ms, pose0, clamped);
  const badge = info.active
    ? `<span class="badge clamp">${info.label}</span>`
    : `<span class="badge">${info.label}</span>`;
  const html = (side, pose, extra) => `
    word span: <b>${(spans.find(s=>ms>=s.startMs&&ms<s.endMs)?.word ?? "—").trim() || "—"}</b><br>
    rhubarb cue: <b>${cue}</b> (A shut · E/F round · D wide)<br>
    mouthOpen: <b>${pose.mouthOpen.toFixed(2)}</b> · mouthWidth: <b>${pose.mouthWidth.toFixed(2)}</b><br>
    bands L/M/H/all: ${bands.low.toFixed(2)}/${bands.mid.toFixed(2)}/${bands.high.toFixed(2)}/${bands.all.toFixed(2)}<br>
    clamp: ${extra}${badge}`;
  document.getElementById("r0").innerHTML = html("L", pose0, "n/a (baseline)");
  document.getElementById("r1").innerHTML = html("R", pose1final, "");
  requestAnimationFrame(step);
}
requestAnimationFrame(step);

document.getElementById("play").onclick = () => { playing = true; };
document.getElementById("pause").onclick = () => { playing = false; };
const loopBtn = document.getElementById("loop");
loopBtn.onclick = () => { loop = !loop; loopBtn.textContent = "Loop: " + (loop?"on":"off"); };
