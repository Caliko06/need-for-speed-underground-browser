// Plays what the dsound mixer (host/dsound.c) writes into its ring in the shared heap, with an
// AudioWorklet. The mixer makes 44.1 kHz; the context runs at 48 kHz (?sr= picks another rate), because Safari
// 17.5 distorts a 44.1 kHz context that has a worklet (WebKit bug 274507, fixed since), so the worklet resamples. The mixer runs on the wall
// clock; the worklet follows it: up to 0.2 % faster or slower for slow drift, a resync for a jump.
// The browser starts audio only after a key or a click on the page.
'use strict';
const AUDIO_WORKLET = `
const SRC = 44100, RATIO = SRC / sampleRate, NUDGE = 0.002;   // RATIO: ring frames per output frame
class Ring extends AudioWorkletProcessor {
  constructor() {
    super();
    this.fade = 0; this.resyncs = 0; this.l = this.r = 0;
    this.frac = 0;                                         // position between ring frames taken and taken + 1
    this.nudge = 0; this.landing = false; this.lost = 0;
    this.newWindow(); this.lowRun = this.highRun = 0;
    this.port.onmessage = e => {
      // Single-thread build: transferred stereo blocks feed a worklet-local ring.
      // Only the shared build receives a reference to the Wasm heap.
      if (e.data.pcm) {
        const pcm = e.data.pcm;
        const pos = 2 * (this.h[0] % this.n);
        const first = Math.min(pcm.length, this.f.length - pos);
        this.f.set(pcm.subarray(0, first), pos);
        if (first < pcm.length) this.f.set(pcm.subarray(first));
        this.h[0] += pcm.length / 2;
        return;
      }
      const { buffer, hdr, level, capacity } = e.data;
      this.level = level; this.acc = 0; this.cnt = 0;
      if (capacity) {
        this.local = true;
        this.n = capacity;
        this.h = new Uint32Array(8);
        this.f = new Float32Array(2 * capacity);
        this.reportAt = 0;
        return;
      }
      this.h = new Uint32Array(buffer, hdr, 8);           // written, taken, ring address, ring frames, underruns, resyncs
      this.f = new Float32Array(buffer, this.h[2], 2 * this.h[3]);
      this.n = this.h[3];
    };
  }
  newWindow() { this.wMin = Infinity; this.wSum = this.wCnt = this.wOut = 0; }
  // Once a second: does the distance to the mixer sit near an underrun or near a resync? Two seconds in a row start
  // a nudge, and it lasts until the distance is back in the middle. Distances are ring frames.
  drift(behind, frames) {
    this.wMin = Math.min(this.wMin, behind); this.wSum += behind; this.wCnt++;
    if ((this.wOut += frames) < sampleRate) return;
    const k = this.local ? 4 : 1, min = this.wMin, mean = this.wSum / this.wCnt;
    this.newWindow();
    const low = min < 256 * k && mean < 2048 * k, high = mean > 2560 * k && min > 512 * k;
    this.lowRun = low ? this.lowRun + 1 : 0;
    this.highRun = high ? this.highRun + 1 : 0;
    if (this.lowRun >= 2) { this.nudge = -NUDGE; this.landing = false; }
    else if (this.highRun >= 2) { this.nudge = NUDGE; this.landing = false; }
    else if (this.nudge < 0 ? min >= 512 * k || mean >= 2048 * k : this.nudge > 0 && (mean <= 1536 * k || min <= 512 * k)) {
      if (RATIO === 1) this.landing = true;                // go on to the next whole frame, then copy 1:1 again
      else this.nudge = 0;
    }
  }
  process(inputs, outputs) {
    const l = outputs[0][0], r = outputs[0][1] || l;
    if (!this.h) return true;
    const written = Atomics.load(this.h, 0);
    let taken = this.h[1];
    const behind = (written - taken) >>> 0;
    // Wait for the start cushion before draining so both SAB and local rings actually reach 'started' and activate drift control.
    if (!this.started && behind < (this.local ? 4096 : 1024)) return true;
    if (!this.started && behind >= 1024 && behind <= (this.local ? 12288 : 8192)) {   // the context ran before the mixer: nothing to skip
      this.started = true;
      this.port.postMessage({ started: true });
    }
    if (behind > (this.local ? 12288 : 8192)) {                                   // start, or the page was paused: catch up
      taken = (written - (this.local ? 4096 : 1024)) >>> 0;
      if (this.started) { this.fade = 64; Atomics.add(this.h, 5, 1); this.port.postMessage({ resync: ++this.resyncs, behind }); }
      else this.port.postMessage({ started: true });
      this.started = true;
      this.frac = this.nudge = this.lowRun = this.highRun = 0; this.landing = false; this.newWindow();
    } else if (this.started) this.drift(behind, l.length);
    let silent = 0, frac = this.frac, step = RATIO * (1 + this.nudge);
    for (let i = 0; i < l.length; i++) {
      let a = 0, b = 0;
      const left = (written - taken) >>> 0;
      if (step === 1 && frac === 0 ? left > 0 : left > 2) {   // else underrun: silence
        const k = 2 * (taken % this.n);
        if (step === 1 && frac === 0) {
          a = this.f[k]; b = this.f[k + 1];
          taken = (taken + 1) >>> 0;
        } else {
          // 4-point Catmull-Rom cubic Hermite interpolation (preserves 5-10 kHz treble vs linear).
          const k0 = 2 * (((taken - 1) >>> 0) % this.n);
          const k2 = 2 * (((taken + 1) >>> 0) % this.n);
          const k3 = 2 * (((taken + 2) >>> 0) % this.n);
          const t = frac, t2 = t * t, t3 = t2 * t;
          const a0 = this.f[k0], a1 = this.f[k], a2 = this.f[k2], a3 = this.f[k3];
          const b0 = this.f[k0 + 1], b1 = this.f[k + 1], b2 = this.f[k2 + 1], b3 = this.f[k3 + 1];
          a = a1 + 0.5 * t * (a2 - a0 + t * (2 * a0 - 5 * a1 + 4 * a2 - a3 + t * (3 * (a1 - a2) + a3 - a0)));
          b = b1 + 0.5 * t * (b2 - b0 + t * (2 * b0 - 5 * b1 + 4 * b2 - b3 + t * (3 * (b1 - b2) + b3 - b0)));
          frac += step;
          const whole = Math.min(Math.floor(frac), left);     // left: a context under 44.1 kHz steps over frames
          taken = (taken + whole) >>> 0; frac -= Math.floor(frac);
          if (this.landing && frac <= NUDGE) { frac = this.nudge = 0; step = 1; this.landing = false; }
        }
      } else if (this.started) silent++;
      if (this.fade > 0) {                                 // the jump: last sample fades out as the new one fades in
        const w = this.fade-- / 64;
        a = w * this.l + (1 - w) * a; b = w * this.r + (1 - w) * b;
      } else { this.l = a; this.r = b; }
      l[i] = a; r[i] = b;
      if (this.level) this.acc += a * a + b * b;
    }
    if (this.level && (this.cnt += l.length) >= (this.local ? 1 : 5) * sampleRate) {   // ?audiolog=1: the mean level of the last 5 s
      const power = this.acc / (2 * this.cnt);
      this.port.postMessage({ level: (10 * Math.log10(power + 1e-12)).toFixed(1), rms: Math.sqrt(power) });
      this.acc = this.cnt = 0;
    }
    this.frac = frac;
    Atomics.store(this.h, 1, taken);
    if (silent) {                                          // telemetry (web/telemetry.js), in ring frames like the rest
      const lost = this.lost + silent * RATIO, whole = Math.floor(lost);
      this.lost = lost - whole;
      Atomics.add(this.h, 4, whole);
    }
    if (this.local && (this.reportAt += l.length) >= 4096) {
      this.reportAt = 0;
      this.port.postMessage({ taken, underruns: this.h[4], resyncs: this.h[5] });
    }
    return true;
  }
}
registerProcessor('rn-ring', Ring);`;

// log gets one line per catch-up after the start (the resync counter).
async function startAudio(M, log) {
  let ctx;
  try { ctx = new AudioContext({ sampleRate: Number(RN_Q.get('sr')) || 48000 }); }
  catch { ctx = new AudioContext(); }                      // the device's own rate: the worklet resamples to any
  window.RN_ACTX = ctx;
  if (navigator.userActivation?.hasBeenActive) ctx.resume().catch(() => {});   // a key before the game booted (the launcher cover, web/index.html ?fast=1)
  const url = URL.createObjectURL(new Blob([AUDIO_WORKLET], { type: 'text/javascript' }));
  await ctx.audioWorklet.addModule(url);
  const node = new AudioWorkletNode(ctx, 'rn-ring', { numberOfInputs: 0, outputChannelCount: [2] });
  const hdr = M._rn_audio_ring(), level = RN_Q.get('audiolog') === '1';
  const header = new Uint32Array(M.HEAPU8.buffer, hdr, 8);
  node.port.onmessage = ({ data }) => {
    if (data.taken !== undefined) {
      header[1] = data.taken;
      header[4] = data.underruns;
      header[5] = data.resyncs;
    } else if (data.level) {
      log(`audio level ${data.level} dBFS` + (M.rnNoSab ? ` RMS ${data.rms.toFixed(6)}` : ''));
    } else log(data.started ? 'audio started' : `audio resync ${data.resync}: ${data.behind} frames behind, 64-frame fade`);
  };
  if (M.rnNoSab) {
    node.port.postMessage({ capacity: header[3], level });
    M.rnPCM = (ptr, frames) => {
      if (ctx.state !== 'running') return;
      const pcm = new Float32Array(M.HEAPU8.buffer, ptr, 2 * frames).slice();
      node.port.postMessage({ pcm }, [pcm.buffer]);
      header[0] += frames;
    };
  } else node.port.postMessage({ buffer: M.HEAPU8.buffer, hdr, level });
  let out = ctx.destination;   // ?mute=1: headed test runs stay silent; the ring still drains, so timing is unchanged (GOAL 2026-11-05)
  // ?vol=0..100: the launcher's volume, one gain on the whole mix
  const vol = RN_Q.get('mute') === '1' ? 0 : Math.max(0, Math.min(100, Number(RN_Q.get('vol') ?? 100) || 0)) / 100;
  if (vol < 1) { const g = ctx.createGain(); g.gain.value = vol * vol; g.connect(out); out = g; }   // squared: an even-sounding slider
  // iOS Safari defaults WebAudio to 'ambient', which the hardware silent switch mutes; request 'playback' so game audio plays.
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
  node.connect(out);
  const resume = () => { if (RN_APP.state !== 'paused' && ctx.state !== 'running' && ctx.state !== 'closed') ctx.resume().catch(() => {}); };
  addEventListener('keydown', resume, true);
  addEventListener('mousedown', resume, true);
  addEventListener('touchend', resume, true);            // iOS only unlocks audio from touchend / click, not touchstart
  addEventListener('click', resume, true);
  // iOS interrupts the context (a call, Siri, another app's sound) and does not always bring it back or say when it can:
  // ask on every change of state, and once a second while interrupted. The page's own suspend() is in 'paused'.
  let retry = 0;
  const recover = () => {
    clearTimeout(retry);
    if (RN_APP.state !== 'run' || ctx.state === 'running' || ctx.state === 'closed') return;
    resume();
    if (ctx.state === 'interrupted') retry = setTimeout(recover, 1000);
  };
  ctx.onstatechange = recover;
  // web/app.js: silent while paused (hidden page, phone upright); back on 'run' (iOS suspends it by itself when the tab hides)
  RN_APP.on(s => { if (s === 'paused') ctx.suspend().catch(() => {}); else if (s === 'run') recover(); });
  return ctx;
}
