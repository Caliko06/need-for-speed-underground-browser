// Cheats: the panel over the running game, and the key that opens it. The engine owns the switches (host/cheats.c rn_cheats_*); this
// file only shows them, so the CHEATS row of the main menu, the key and the touch button always agree.
//   open/close: the saved key (localStorage 'rn_cheats_key', a KeyboardEvent.code; default Backquote, F2 is the debug panel) or Esc.
//   panel:      up / down pick, Enter / Space / left / right or a click or a tap switches. The race keeps running behind it.
// Load it before boot.js: its capture listeners must come before web/input.js's.
'use strict';
(() => {
  const KEY = 'rn_cheats_key', DEFAULT = 'Backquote';
  const es = () => (window.RN_LANG || document.documentElement.lang || '').startsWith('es');
  const T = {   // id: [en name, en hint, es name, es hint]
    nos: ['Infinite nitrous', 'Your tank stays full. Needs a nitrous kit.', 'Nitro infinito', 'Tu tanque no baja. Necesita kit de nitro.'],
    torque: ['Double torque', 'Engine torque x2, rivals too.', 'Doble torque', 'Torque x2, también los rivales.'],
    gravity: ['Low gravity', 'Longer jumps, less grip.', 'Gravedad baja', 'Saltos largos, menos agarre.'],
    slowmo: ['Slow motion', 'The race runs at 40% speed.', 'Cámara lenta', 'La carrera va al 40%.'],
    drift: ['Drift handling', 'Drift physics in every mode.', 'Manejo de drift', 'Física de drift en cualquier modo.'],
    notraffic: ['No traffic', 'From the next race on.', 'Sin tráfico', 'Desde la próxima carrera.'],
    unlock: ['Unlock everything', 'Cars, parts and tracks while it is on.', 'Desbloquear todo', 'Autos, piezas y pistas mientras esté activo.'],
    money: ['Free shopping', 'Buy anything; your cash does not drop.', 'Compras gratis', 'Compra lo que sea; tu dinero no baja.'],
    codes: ['All secret codes', 'The 27 codes typed at the menu, at once.', 'Todos los códigos', 'Los 27 códigos del menú, de una vez.'],
    win: ['Win this race', 'Counts as first place.', 'Ganar esta carrera', 'Cuenta como primer lugar.'],
  };
  const S = {
    title: ['Cheats', 'Trucos'], on: ['On', 'Sí'], off: ['Off', 'No'], go: ['Go', 'Usar'], sent: ['Sent', 'Listo'], net: ['Offline only', 'Solo sin red'],
    save: ['Can be saved in your career', 'Se puede guardar en tu carrera'], key: ['Menu key', 'Tecla del menú'], rebind: ['Rebind', 'Cambiar'],
    press: ['Press a key (Esc cancels)', 'Presiona una tecla (Esc cancela)'], reset: ['Reset', 'Restablecer'], close: ['Close', 'Cerrar'],
    clash: ['The game uses this key too. The cheats menu wins.', 'El juego también usa esta tecla. Gana el menú de trucos.'],
    old: ['Cheats need the new engine build.', 'Los trucos necesitan el motor nuevo.'],
  };
  const t = k => S[k][es() ? 1 : 0];
  const read = () => { try { return localStorage.getItem(KEY) || DEFAULT; } catch { return DEFAULT; } };
  let hot = read(), open = false, listening = false, sel = 0, list = null, flash = -1, timer = 0;
  const eng = () => { const M = window.RN_M; return M && M._rn_cheats_toggle && M._rn_cheats_state && M._rn_cheats_list && M._rn_cheats_open ? M : null; };
  const nice = c => ({ Backquote: '` (~)', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\', IntlBackslash: '<' })[c]
    || c.replace(/^Key|^Digit/, '').replace(/^Arrow/, '').replace(/^Numpad/, 'Num ').replace(/([a-z])([A-Z])/g, '$1 $2');
  function getList(M) {
    if (list) return list;
    const h = M.HEAPU8; let p = M._rn_cheats_list() >>> 0, s = '';
    while (h[p]) s += String.fromCharCode(h[p++]);
    return (list = JSON.parse(s));
  }

  const css = document.createElement('style');
  css.textContent = `
    #rnch { position: fixed; inset: 0; z-index: 40; display: none; align-items: center; justify-content: flex-end; background: linear-gradient(90deg, rgba(3,12,18,.12), rgba(3,12,18,.72));
      font: italic 700 17px/1.15 "Avenir Next Condensed", "DIN Condensed", "Bahnschrift", "Roboto Condensed", "Arial Narrow", Arial, sans-serif; color: #dff1fb;
      padding: max(10px, env(safe-area-inset-top)) max(24px, env(safe-area-inset-right)) max(10px, env(safe-area-inset-bottom)) 24px; box-sizing: border-box; user-select: none; -webkit-user-select: none; }
    #rnch.on { display: flex; }
    #rnch .panel { width: min(470px, 100%); max-height: 100%; display: flex; flex-direction: column; background: rgba(4,24,34,.88); border: 1px solid rgba(92,150,184,.34); }
    #rnch header, #rnch footer { display: flex; align-items: center; gap: 10px; padding: 8px 14px; flex: none; }
    #rnch header { background: linear-gradient(90deg, transparent, rgba(46,120,158,.6)); text-transform: uppercase; font-size: 24px; letter-spacing: .04em; }
    #rnch header span { flex: 1; }
    #rnch .rows { overflow: auto; touch-action: pan-y; overscroll-behavior: contain; min-height: 0; }
    #rnch .row { display: grid; grid-template-columns: 1fr auto; column-gap: 14px; align-items: center; width: 100%; min-height: 48px; padding: 6px 14px; border: 0; border-top: 1px solid rgba(92,150,184,.16);
      background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
    #rnch .row b { text-transform: uppercase; letter-spacing: .03em; }
    #rnch .row small { grid-column: 1; font: 500 12.5px/1.3 system-ui, sans-serif; color: #9fc0d2; }
    #rnch .row small i { font-style: normal; color: #ffc46b; }
    #rnch .row em { grid-column: 2; grid-row: 1 / span 2; min-width: 58px; padding: 5px 8px; text-align: center; font-size: 15px; text-transform: uppercase; background: rgba(120,160,184,.2); }
    #rnch .row.is em { background: #8fe04a; color: #06230b; }
    #rnch .row.sel { background: rgba(58,142,186,.38); }
    #rnch .row[aria-disabled=true] { opacity: .5; }
    #rnch .row:active em, #rnch footer button:active, #rnch header button:active { transform: scale(.97); }
    #rnch footer { flex-wrap: wrap; border-top: 1px solid rgba(92,150,184,.34); font-size: 15px; }
    #rnch footer kbd { font: inherit; padding: 4px 10px; background: rgba(120,160,184,.24); }
    #rnch footer p { margin: 0; flex-basis: 100%; font: 500 12.5px/1.3 system-ui, sans-serif; color: #ffc46b; }
    #rnch footer p:empty { display: none; }
    #rnch button.b { min-height: 44px; padding: 4px 14px; border: 0; background: rgba(58,142,186,.5); color: #fff; font: inherit; font-size: 15px; text-transform: uppercase; cursor: pointer; transition: transform .12s; }
    #rnch button:focus-visible { outline: 2px solid #dff1fb; outline-offset: -2px; }
    #rnch-tap { position: fixed; z-index: 14; left: 50%; bottom: max(6px, env(safe-area-inset-bottom)); transform: translateX(-50%); display: none; min-width: 72px; min-height: 44px; padding: 0 12px;
      border: 1px solid rgba(223,241,251,.3); background: rgba(4,24,34,.3); color: rgba(223,241,251,.72); font: 700 11px/1 system-ui, sans-serif; letter-spacing: .08em; text-transform: uppercase; touch-action: manipulation; }
    #rnch-tap.on { display: block; }
    @media (prefers-reduced-motion: reduce) { #rnch button { transition: none; } }`;
  document.head.append(css);
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt !== undefined) e.textContent = txt; return e; };
  const root = el('div'); root.id = 'rnch'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true');
  const panel = el('div', 'panel'), head = el('header'), title = el('span'), shut = el('button', 'b'), rows = el('div', 'rows'), foot = el('footer');
  const keyName = el('span'), kbd = el('kbd'), bind = el('button', 'b'), reset = el('button', 'b'), note = el('p');
  head.append(title, shut); foot.append(keyName, kbd, bind, reset, note); panel.append(head, rows, foot); root.append(panel);
  const tap = el('button'); tap.id = 'rnch-tap';
  document.body.append(root, tap);
  for (const b of [shut, bind, reset, tap]) b.type = 'button', b.tabIndex = -1;

  function draw() {
    const M = eng(); if (!M || !open) return;
    const L = getList(M), st = M._rn_cheats_state() >>> 0, l = es() ? 2 : 0;
    if (rows.children.length !== L.length) rows.replaceChildren(...L.map((c, i) => {
      const r = el('button', 'row'); r.type = 'button'; r.tabIndex = -1;
      r.append(el('b'), el('em'), el('small'));
      r.addEventListener('click', () => { sel = i; flip(i); });
      return r;
    }));
    L.forEach((c, i) => {
      const r = rows.children[i], [b, em, small] = r.children, x = T[c.id] || [c.id, '', c.id, ''], on = st >>> i & 1, no = st >>> (16 + i) & 1;
      r.className = 'row' + (on || flash === i ? ' is' : '') + (sel === i ? ' sel' : '');
      r.setAttribute('aria-disabled', no ? 'true' : 'false');
      if (!c.action) r.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.textContent = x[l]; em.textContent = no ? t('net') : c.action ? t(flash === i ? 'sent' : 'go') : t(on ? 'on' : 'off');
      small.textContent = x[l + 1] + ' ';
      if (c.scope === 'profile') small.append(el('i', '', t('save')));
    });
    title.textContent = t('title'); shut.textContent = t('close'); keyName.textContent = t('key'); kbd.textContent = listening ? '...' : nice(hot);
    bind.textContent = t('rebind'); reset.textContent = t('reset');
    let clash = /^(Enter|Escape|Arrow\w+)$/.test(hot); try { clash = clash || BIND_KEYS.some(([id]) => BINDS.keys[id] === hot); } catch {}
    note.textContent = listening ? t('press') : clash ? t('clash') : '';
  }
  function flip(i) {
    const M = eng(); if (!M) return;
    const c = getList(M)[i]; if (!c) return;
    const r = M._rn_cheats_toggle(i);
    if (c.action && r === 1) { flash = i; setTimeout(() => { flash = -1; draw(); }, 900); }
    draw();
  }
  function show() {
    const M = eng();
    if (open) return;
    if (!M) { if (window.RN_M) window.rnToast?.(t('old'), 3000); return; }
    open = true; listening = false;
    M._rn_cheats_open(1);
    if (document.pointerLockElement) document.exitPointerLock();
    root.classList.add('on'); draw(); tapShow();
    timer = setInterval(draw, 250);                    // going online or a switch made elsewhere shows here too
  }
  function hide() {
    if (!open) return;
    open = listening = false; clearInterval(timer);
    root.classList.remove('on');
    eng()?._rn_cheats_open(0);
    document.getElementById('screen')?.focus(); tapShow();
  }
  function setHot(code) {
    hot = code;
    try { code === DEFAULT ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, code); } catch {}
    listening = false; draw();
  }
  bind.addEventListener('click', () => { listening = !listening; draw(); });
  reset.addEventListener('click', () => setHot(DEFAULT));
  shut.addEventListener('click', hide);
  tap.addEventListener('click', show);
  root.addEventListener('click', e => { if (e.target === root) hide(); });
  // Fingers and clicks on the panel stay there; the canvas keeps the focus, so the keys keep one path.
  for (const n of ['mousedown', 'mouseup', 'wheel', 'touchstart', 'touchmove', 'touchend', 'pointerdown', 'pointerup']) root.addEventListener(n, e => e.stopPropagation(), { passive: true });
  root.addEventListener('mousedown', e => e.preventDefault());

  const bindsOpen = () => { try { return BINDS.open; } catch { return false; } };   // web/binds.js: it is waiting for a key of its own
  const typing = e => { const n = e.target; return n && (n.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(n.tagName || '')); };
  addEventListener('keydown', e => {
    const c = e.code || e.key;                         // some phone keyboards send no code
    if (!open) {
      if (c !== hot || e.repeat || e.ctrlKey && !/^Control/.test(c) || e.metaKey && !/^Meta/.test(c) || typing(e) || !eng() || bindsOpen()) return;
      e.preventDefault(); e.stopImmediatePropagation(); show(); return;
    }
    if (e.metaKey && !listening) return;               // the browser's own shortcuts
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.repeat && !/^Arrow(Up|Down)$/.test(c)) return;
    if (listening) { if (c === 'Escape') { listening = false; draw(); } else if (c) setHot(c); return; }
    if (c === hot || c === 'Escape') { hide(); return; }
    const n = getList(eng()).length;
    if (c === 'ArrowDown' || c === 'ArrowUp') { sel = (sel + (c === 'ArrowDown' ? 1 : n - 1)) % n; draw(); rows.children[sel]?.scrollIntoView({ block: 'nearest' }); }
    else if (/^(Enter|NumpadEnter|Space|ArrowLeft|ArrowRight)$/.test(c)) flip(sel);
  }, true);
  // keyup is left alone on purpose: a key held when the panel opened must still reach web/input.js as released.

  // Touch: a thin button while driving (in the menus the CHEATS row does it).
  const touch = () => { const o = document.getElementById('touch'); return !!o && getComputedStyle(o).display !== 'none'; };
  const racing = () => { const M = eng(); return !!M && M._rn_cheats_state() >>> 31 === 1; };
  function tapShow() { tap.textContent = t('title'); tap.classList.toggle('on', !open && touch() && racing()); }
  setInterval(tapShow, 1000);

  window.rnCheats = { open: show, close: hide, toggle: () => (open ? hide() : show()), get isOpen() { return open; }, get key() { return hot; }, setKey: setHot };
})();
