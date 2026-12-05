// gamepad.js -- an external game controller (the browser's Gamepad API: USB / Bluetooth pads) -> MZ key names (2026-12-05)
//   Pure functions only (no DOM): ui.js reads navigator.getGamepads() once a frame, asks for the keys wanted now, and presses / lets go
//   the difference.  The directions follow the "ゲーム" pane's profile (the wheel: 8 ways; 'cross': one at a time; 'lr': left / right
//   only; 'none'), sent as the arrows or the ten-key 8 2 4 6 as that pane does.  The buttons follow the keys of the same profile (the
//   author's preset for the game, the player's own, or the standard ones): the action keys in the order SPACE, CR, then the rest as laid
//   out, and A B X Y take them in turn (one action: all four fire it); L1 / L2 take the second, R1 / R2 the first.  Start = pause.
//   Select held (2026-12-05): a shift for the player's own commands, nothing goes to the MZ while it is down:
//   Select + L1 = quick save, Select + R1 = quick load (read: sel, save, load).
(function (g) {
  'use strict';
  const DEAD = 0.5;   // stick: past half of its travel
  const STD_ACTIONS = ['SPACE', 'CR', 'Z', 'X'];   // a game without a preset: A B X Y
  // profile cells -> the action key names, in the order the buttons take them
  function actions(cells, isDefault) {
    if (isDefault) return STD_ACTIONS.slice();
    const names = [];
    cells.slice().sort((a, b) => (a.r - b.r) || (a.c - b.c)).forEach(k => { if (k.k !== 'PAUSE' && !names.includes(k.k)) names.push(k.k); });
    const pri = n => n === 'SPACE' ? 0 : n === 'CR' ? 1 : 2;
    return names.map((n, i) => [pri(n), i, n]).sort((a, b) => (a[0] - b[0]) || (a[1] - b[1])).map(x => x[2]);
  }
  // plan: { shape, dir: {u,d,l,r: key name}, btn: { buttonIndex: key name } }; own = the player's own button map { index: key name or '' }
  function plan(cells, shape, dirNames, isDefault, own) {
    const a = actions(cells, isDefault), btn = {};
    if (a.length) {
      [0, 1, 2, 3].forEach(i => { btn[i] = a[i % a.length]; });
      btn[5] = btn[7] = a[0]; btn[4] = btn[6] = a[1] || a[0];
    }
    if (own) for (const i in own) { if (own[i]) btn[i] = own[i]; else delete btn[i]; }
    return { shape: shape || 'wheel', dir: dirNames, btn };
  }
  // a hat switch reported as an axis (a pad the browser does not know as "standard": Chrome on Windows gives a Bluetooth SNES pad's
  //   cross as axes[9]): 8 steps from up, clockwise, -1 + 2/7 each; at rest about 1.29.  -> [up, down, left, right]
  const HAT = [[1, 0, 0, 0], [1, 0, 0, 1], [0, 0, 0, 1], [0, 1, 0, 1], [0, 1, 0, 0], [0, 1, 1, 0], [0, 0, 1, 0], [1, 0, 1, 0]];
  function hat(p) {
    if (p.mapping === 'standard') return null;
    for (let i = 4; i < p.axes.length; i++) {
      const v = p.axes[i]; if (!(v >= -1.05 && v <= 1.05)) continue;
      const k = Math.round((v + 1) * 3.5);
      if (k >= 0 && k < 8 && Math.abs(v - (-1 + k * 2 / 7)) < 0.06) return HAT[k];
    }
    return null;
  }
  // the pads (navigator.getGamepads()) -> { keys: Set of key names, start: Start is down }
  function read(pads, pl) {
    const keys = new Set(); let start = false, any = false, sel = false, save = false, load = false;
    for (const p of pads) {
      if (!p || !p.connected) continue;
      any = true;
      const b = i => !!(p.buttons[i] && (p.buttons[i].pressed || p.buttons[i].value > 0.5)), ax = i => p.axes[i] || 0;
      let u = b(12), d = b(13), l = b(14), r = b(15);
      const x = ax(0), y = ax(1);
      const h = hat(p); if (h) { u = u || !!h[0]; d = d || !!h[1]; l = l || !!h[2]; r = r || !!h[3]; }
      if (!(u || d || l || r)) { u = y < -DEAD; d = y > DEAD; l = x < -DEAD; r = x > DEAD; }
      if (pl.shape === 'lr') { u = d = false; }
      else if (pl.shape === 'cross' && (u || d) && (l || r)) {   // one direction at a time: the one the stick leans on more (a digital diagonal: left / right)
        if (Math.abs(y) > Math.abs(x) && !b(12) && !b(13)) { l = r = false; } else { u = d = false; }
      } else if (pl.shape === 'none') u = d = l = r = false;
      if (u && d) u = d = false; if (l && r) l = r = false;
      if (pl.shape !== 'none') { if (u) keys.add(pl.dir.u); if (d) keys.add(pl.dir.d); if (l) keys.add(pl.dir.l); if (r) keys.add(pl.dir.r); }
      for (const i in pl.btn) if (b(+i)) keys.add(pl.btn[i]);
      if (b(9)) start = true;
      if (b(8)) { sel = true; if (b(4)) save = true; if (b(5)) load = true; }
    }
    if (sel) keys.clear();
    return { keys, start, any, sel, save, load };
  }
  g.MZGAMEPAD = { actions, plan, read, hat };
  if (typeof module !== 'undefined' && module.exports) module.exports = g.MZGAMEPAD;
})(typeof globalThis !== 'undefined' ? globalThis : this);
