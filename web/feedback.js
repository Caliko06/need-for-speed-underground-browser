// Feedback button: the player's words plus light context -> the crash beacon (/crash, rn-feedback-1, tools/crash/worker.js).
// Anonymous. Local dev (no RN_PUBLIC) sends nothing: it keeps the reports in localStorage.rn_feedback_local.
// Loaded before the game's scripts so its capture listeners run first: while the box is open no key reaches the game,
// the bindings or boot.js' key log (which crash reports carry).
(() => {
  let open = false, root, btn, box, text, send, note, away = 0, esc = false, shut = 0;
  const errs = [], es = /^es/i.test(window.RN_LANG || navigator.language), T = (en, sp) => es ? sp : en;
  const mine = e => e.target instanceof Element && e.target.closest('#rn-fb, #rn-fb-btn');

  for (const type of ['keydown', 'keyup', 'keypress']) addEventListener(type, e => {
    if (esc && e.code === 'Escape' && type === 'keyup') { esc = false; e.stopImmediatePropagation(); return; }   // the Esc that closed the box
    if (!open || /^F(11|12)$/.test(e.code)) return;
    e.stopImmediatePropagation();
    if (type !== 'keydown') return;
    if (e.code === 'Escape') { e.preventDefault(); esc = true; toggle(false); }
    else if (e.code === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); }
    else if (/^F\d+$/.test(e.code)) e.preventDefault();
  }, true);
  // Touches on our UI must not reach the game's touch layer or the go-full-screen handler; the click still happens.
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'wheel'])
    addEventListener(type, e => { if (open || mine(e)) e.stopImmediatePropagation(); }, { capture: true, passive: true });

  const keepErr = s => { s = String(s).slice(0, 300); errs.push(s); if (errs.length > 5) errs.shift(); try { localStorage.rn_last_err = new Date().toISOString().slice(0, 16) + ' ' + s.slice(0, 270); } catch {} };
  addEventListener('error', e => { if (e.message) keepErr(`${e.message} at ${e.filename}:${e.lineno}`); });
  addEventListener('unhandledrejection', e => keepErr('rejection: ' + (e.reason?.message || e.reason)));
  // The last error of an earlier load: after a crash the player reloads, then writes.
  let last = ''; try { last = localStorage.rn_last_err || ''; } catch {}

  function context() {
    const log = typeof allLog !== 'undefined' ? allLog : [], C = window.RN_CROWD, u = navigator.userAgent;
    return {
      v: window.RN_V || '', sid: typeof RN_SID !== 'undefined' ? RN_SID : '', screen: (window.RN_FE || []).join(','),
      state: typeof RN_APP !== 'undefined' ? RN_APP.state : '', tier: window.RN_TIER || '', coarse: matchMedia('(pointer: coarse)').matches,
      gpu: log.filter(l => /gpu\.js: (adapter|WebGL)| mode: /.test(l)).slice(0, 4).map(l => l.slice(0, 300)),
      ua: u, sv: /Version\/(\d+(?:\.\d+)?)/.exec(u)?.[1] || '', view: `${innerWidth}x${innerHeight} dpr ${devicePixelRatio}`,
      url: location.pathname + (typeof RN_SEARCH !== 'undefined' ? RN_SEARCH : location.search),
      room: C?.ws ? `${C.roomCode} (${C.peers.size} peers)` : '',
      err: [...log.filter(l => /JS (error|rejection)|STOP|Abort|RuntimeError/.test(l)).slice(-3), ...errs].slice(-5).map(l => l.slice(0, 300)), last,
    };
  }

  function keepLocal(j) {
    try { localStorage.rn_feedback_local = JSON.stringify([...JSON.parse(localStorage.rn_feedback_local || '[]'), j].slice(-20)); return true; } catch { return false; }
  }

  async function submit() {
    const msg = text.value.trim().slice(0, 600);
    if (!msg || send.disabled) { if (!msg) text.focus(); return; }
    send.disabled = true; note.textContent = T('Sending…', 'Enviando…');
    const j = { format: 'rn-feedback-1', t: Date.now(), msg, tags: [...box.querySelectorAll('[aria-pressed=true]')].map(b => b.dataset.tag), ...context() };
    let ok = false;
    if (!window.RN_PUBLIC) ok = keepLocal(j);
    else try { ok = (await fetch('/crash', { method: 'POST', body: JSON.stringify(j), keepalive: true, signal: AbortSignal.timeout(8000) })).ok; } catch {}
    if (!ok) { keepLocal(j); send.disabled = false; note.textContent = T("Couldn't send. Your text is still here, try again.", 'No se envió. Tu texto sigue aquí, intenta de nuevo.'); return; }
    note.textContent = T('Sent ✓', 'Enviado ✓');
    text.value = ''; for (const b of box.querySelectorAll('[aria-pressed]')) b.setAttribute('aria-pressed', 'false');
    shut = setTimeout(() => toggle(false), 900);
  }

  function toggle(on) {
    if (on === open) return;
    open = on; root.hidden = !on; clearTimeout(shut);
    if (on) { send.disabled = false; note.textContent = T('Anonymous: your words + browser/GPU info.', 'Anónimo: tu texto + datos de navegador/GPU.'); document.exitPointerLock?.(); text.focus(); }
    else document.getElementById('screen')?.focus();
  }

  function build() {
    const css = document.createElement('style');
    css.textContent = `
      #rn-fb-btn { position: fixed; top: 10px; right: 52px; z-index: 15; width: 34px; height: 34px; padding: 0; border-radius: 50%; border: 1px solid rgba(255,255,255,.25);
        background: rgba(8,14,28,.7); color: #bae6fd; display: flex; align-items: center; justify-content: center; cursor: pointer; opacity: .45; transition: opacity .16s, transform .12s; }
      #rn-fb-btn:hover, #rn-fb-btn:focus-visible { opacity: 1; } #rn-fb-btn:active, #rn-fb button:active { transform: scale(.97); }
      #rn-fb-btn.away { opacity: 0; pointer-events: none; }
      body.city-driving #rn-fb-btn, body[data-touch=drive] #rn-fb-btn { display: none; }
      @media (pointer: coarse) { #rn-fb-btn { top: max(10px, env(safe-area-inset-top)); right: calc(max(16px, env(safe-area-inset-right)) + 54px); width: 44px; height: 44px; } }
      #rn-fb { position: fixed; inset: 0; z-index: 100000; display: flex; align-items: flex-start; justify-content: center; padding: max(12px, 12vh) 12px 12px; box-sizing: border-box;
        overflow: auto; background: rgba(3,6,14,.66); font: 14px/1.4 system-ui, sans-serif; color: #e6edf3; }
      #rn-fb[hidden] { display: none; }
      #rn-fb form { width: 100%; max-width: 380px; box-sizing: border-box; padding: 14px; display: grid; gap: 10px; background: #0b1020; border: 1px solid rgba(56,189,248,.45); border-radius: 12px; box-shadow: 0 0 28px rgba(56,189,248,.22); }
      #rn-fb header { all: unset; display: flex; justify-content: space-between; align-items: center; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
      #rn-fb textarea { width: 100%; box-sizing: border-box; min-height: 92px; resize: vertical; padding: 8px; border-radius: 8px; border: 1px solid #27324a; background: #050914; color: #fff; font: 16px/1.4 system-ui, sans-serif; -webkit-user-select: text; user-select: text; }
      #rn-fb button { font: 600 12px system-ui, sans-serif; color: #bae6fd; background: rgba(56,189,248,.08); border: 1px solid rgba(56,189,248,.3); border-radius: 999px; padding: 7px 12px; cursor: pointer; transition: transform .12s, background-color .12s; }
      #rn-fb button[aria-pressed=true] { background: #38bdf8; color: #04101c; }
      #rn-fb button[type=submit] { justify-self: end; background: linear-gradient(135deg, #38bdf8, #a855f7); border: 0; color: #fff; padding: 9px 22px; }
      #rn-fb button:disabled { opacity: .5; }
      #rn-fb :focus-visible { outline: 2px solid #fff; outline-offset: 1px; }
      #rn-fb .tags { display: flex; flex-wrap: wrap; gap: 6px; } #rn-fb small { color: #8b9bb4; }
      @media (prefers-reduced-motion: reduce) { #rn-fb-btn, #rn-fb button { transition: none; } }`;
    document.head.appendChild(css);
    btn = Object.assign(document.createElement('button'), { id: 'rn-fb-btn', type: 'button', title: 'Feedback', tabIndex: -1 });
    btn.setAttribute('aria-label', 'Feedback');
    btn.innerHTML = '<svg viewBox="0 0 24 24" width="55%" height="55%" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v11H11l-5 4v-4H4z"/></svg>';
    root = Object.assign(document.createElement('div'), { id: 'rn-fb', hidden: true });
    root.innerHTML = `<form role="dialog" aria-modal="true" aria-label="Feedback"><header>Feedback <button type="button" data-x aria-label="${T('Close', 'Cerrar')}">✕</button></header>
      <textarea maxlength="600" aria-label="Feedback" placeholder="${T("Tell us what broke or what you'd like...", 'Cuéntanos qué falló o qué te gustaría...')}"></textarea>
      <div class="tags">${['Crash', 'Lag', 'Controls', 'Idea'].map(t => `<button type="button" data-tag="${t}" aria-pressed="false">${t}</button>`).join('')}</div>
      <small role="status"></small><button type="submit">${T('Send', 'Enviar')}</button></form>`;
    box = root.firstChild; text = box.querySelector('textarea'); send = box.querySelector('[type=submit]'); note = box.querySelector('small');
    btn.onclick = () => toggle(true);
    box.onsubmit = e => { e.preventDefault(); submit(); };
    root.onclick = e => {
      if (e.target === root || e.target.closest('[data-x]')) toggle(false);
      const tag = e.target.closest('[data-tag]');
      if (tag) tag.setAttribute('aria-pressed', String(tag.getAttribute('aria-pressed') !== 'true'));
    };
    document.body.append(btn, root);
    // In a race only the game's HUD is on the picture: the button comes back while the mouse moves.
    let t; addEventListener('mousemove', () => { away = performance.now(); btn.classList.remove('away'); clearTimeout(t); t = setTimeout(hide, 1500); }, true);
    const hide = () => btn.classList.toggle('away', (window.RN_FE || []).some(p => /HUD/i.test(p)) && performance.now() - away >= 1500);
    addEventListener('rn-stats', hide); setInterval(hide, 2000);
  }
  if (document.body) build(); else addEventListener('DOMContentLoaded', build);
})();
