// keymap.js -- the PC's keys (KeyboardEvent.code, by position) -> the MZ key matrix [row, bit]
//   The MZ-80B / 2000 / 2200 matrix (the owner's manual, table 4-5): rows 0..11, 8 bits, a pressed key reads 0.
//   SHIFT is the MZ's own key (row 11 bit 2), so the letters on the MZ's keys are what the MZ makes.
(function (g) {
  'use strict';
  const K = {
    // row 0 / 1: function keys, ten-key 8 9 00 . + -
    F1: [0, 0], F2: [0, 1], F3: [0, 2], F4: [0, 3], F5: [0, 4], F6: [0, 5], F7: [0, 6], F8: [0, 7],
    F9: [1, 0], F10: [1, 1], Numpad8: [1, 2], Numpad9: [1, 3], NumpadMultiply: [1, 4], NumpadDecimal: [1, 5], NumpadAdd: [1, 6], NumpadSubtract: [1, 7],
    // row 2: ten-key 0..7
    Numpad0: [2, 0], Numpad1: [2, 1], Numpad2: [2, 2], Numpad3: [2, 3], Numpad4: [2, 4], Numpad5: [2, 5], Numpad6: [2, 6], Numpad7: [2, 7],
    // row 3: TAB SPACE CR cursor BREAK
    Tab: [3, 0], Space: [3, 1], Enter: [3, 2], NumpadEnter: [3, 2], ArrowUp: [3, 3], ArrowDown: [3, 4], ArrowLeft: [3, 5], ArrowRight: [3, 6], Escape: [3, 7], Pause: [3, 7],
    // row 4..7: / A..Z ^ \ ? . ,
    Slash: [4, 0], KeyA: [4, 1], KeyB: [4, 2], KeyC: [4, 3], KeyD: [4, 4], KeyE: [4, 5], KeyF: [4, 6], KeyG: [4, 7],
    KeyH: [5, 0], KeyI: [5, 1], KeyJ: [5, 2], KeyK: [5, 3], KeyL: [5, 4], KeyM: [5, 5], KeyN: [5, 6], KeyO: [5, 7],
    KeyP: [6, 0], KeyQ: [6, 1], KeyR: [6, 2], KeyS: [6, 3], KeyT: [6, 4], KeyU: [6, 5], KeyV: [6, 6], KeyW: [6, 7],
    KeyX: [7, 0], KeyY: [7, 1], KeyZ: [7, 2], Equal: [7, 3], IntlYen: [7, 4], IntlRo: [7, 5], Period: [7, 6], Comma: [7, 7],
    // row 8 / 9: 0..9 : ; - @ [
    Digit0: [8, 0], Digit1: [8, 1], Digit2: [8, 2], Digit3: [8, 3], Digit4: [8, 4], Digit5: [8, 5], Digit6: [8, 6], Digit7: [8, 7],
    Digit8: [9, 0], Digit9: [9, 1], Quote: [9, 2], Semicolon: [9, 3], Minus: [9, 4], BracketLeft: [9, 5], BracketRight: [9, 6],
    // row 10: ] CLR/HOME INST/DEL
    Backslash: [10, 0], Home: [10, 2], Backspace: [10, 3], Delete: [10, 3], Insert: [10, 3],
    // row 11: GRPH SFT-LOCK SHIFT カナ (2026-12-01, the author's choice): GRPH = both Alts (Option on a Mac), カナ =
    //   カタカナひらがな, 無変換, 変換 and a Mac's かな (Lang1).  On the English keyboard the right Alt is カナ (US_KANA:
    //   it has no 変換 keys).  The Ctrls are not used: Ctrl+W / T / N close or open a tab and Chrome does not let a
    //   page stop them (GRPH+W closed the tab).
    AltLeft: [11, 0], AltRight: [11, 0], CapsLock: [11, 1], ShiftLeft: [11, 2], ShiftRight: [11, 2],
    KanaMode: [11, 3], Lang1: [11, 3], NonConvert: [11, 3], Convert: [11, 3],
  };
  const US_KANA = { AltRight: [11, 3] };
  // keys whose keyup may never come (カタカナひらがな on Windows with an IME, a Mac's かな in Chrome): sent as a tap
  const TAP_CODES = new Set(['KanaMode', 'Lang1']);
  // the names on the MZ keys, for the screen keyboard and the table on the page
  const NAMES = [
    ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8'],
    ['F9', 'F10', 'テ8', 'テ9', 'テ00', 'テ.', 'テ+', 'テ-'],
    ['テ0', 'テ1', 'テ2', 'テ3', 'テ4', 'テ5', 'テ6', 'テ7'],
    ['TAB', 'SPACE', 'CR', '↑', '↓', '←', '→', 'BREAK'],
    ['/', 'A', 'B', 'C', 'D', 'E', 'F', 'G'],
    ['H', 'I', 'J', 'K', 'L', 'M', 'N', 'O'],
    ['P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W'],
    ['X', 'Y', 'Z', '^', '\\', '?', '.', ','],
    ['0', '1', '2', '3', '4', '5', '6', '7'],
    ['8', '9', ':', ';', '-', '@', '[', ''],
    [']', '', 'CLR', 'DEL', '', '', '', ''],
    ['GRPH', 'SFT LOCK', 'SHIFT', 'カナ', '', '', '', ''],
  ];
  // arrows -> ten-key 8 2 4 6 (many games move with the ten-key)
  const ARROW_NUM = { ArrowUp: [1, 2], ArrowDown: [2, 2], ArrowLeft: [2, 4], ArrowRight: [2, 6] };
  // what the MZ makes, from MZ-1Z001's key table (2026-11-29): a character -> [row, bit, SHIFT needed].
  //   Used for the English (US) keyboard: its digit and symbol keys send the MZ key that makes the character typed,
  //   with the MZ's SHIFT set as that character needs (the letters still go by position, A = A, SHIFT+A = a, as on the MZ)
  const CHAR = {};
  const plain = { '/': [4, 0], '^': [7, 3], '\\': [7, 4], '?': [7, 5], '.': [7, 6], ',': [7, 7],
    ':': [9, 2], ';': [9, 3], '-': [9, 4], '@': [9, 5], '[': [9, 6], ']': [10, 0] };
  const shifted = { '~': [7, 3], '|': [7, 4], '>': [7, 6], '<': [7, 7], '_': [8, 0], '!': [8, 1], '"': [8, 2], '#': [8, 3],
    '$': [8, 4], '%': [8, 5], '&': [8, 6], "'": [8, 7], '(': [9, 0], ')': [9, 1], '*': [9, 2], '+': [9, 3], '=': [9, 4],
    '`': [9, 5], '{': [9, 6], '}': [10, 0] };
  for (let d = 0; d < 10; d++) CHAR[String(d)] = [d < 8 ? 8 : 9, d & 7, false];
  for (const c in plain) CHAR[c] = [plain[c][0], plain[c][1], false];
  for (const c in shifted) CHAR[c] = [shifted[c][0], shifted[c][1], true];
  // the PC keys that go by the character typed on the English keyboard
  const US_CHAR_CODES = new Set(['Digit0', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9',
    'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Comma', 'Period', 'Slash', 'Backquote']);
  function lookup(code, arrowNum, kb) {
    if (arrowNum && ARROW_NUM[code]) return ARROW_NUM[code];
    if (kb === 'us' && US_KANA[code]) return US_KANA[code];
    return K[code] || null;
  }
  g.MZKEYS = { K, NAMES, ARROW_NUM, lookup, CHAR, US_CHAR_CODES, US_KANA, TAP_CODES, SHIFT: [11, 2] };

  // ---- the MZ-80K / MZ-1200 (2026-12-10): rows 0..9 (8255 port A bits 0-3), 8 bits (port B, a pressed key reads 0).
  //   From the monitor SP-1002's key table and MAME's mz80k matrix.  The cursor keys are two: ↓ (SHIFT: ↑) and → (SHIFT:
  //   ←); CLR/HOME (HOME, SHIFT: CLR), INST/DEL (DEL, SHIFT: INST).  An entry [row, bit, 1] is that key with SHIFT, so the
  //   PC's ↑ is the MZ's SHIFT + ↓.  SHIFT is row 8 bit 0 (the right SHIFT is bit 5).  G1-G25: the graphic keys (bits 5-7
  //   of rows 0-7, 9; their characters are in the user's character ROM).  No ten-key, no function keys, no カナ key (the
  //   SML/CAP key, row 6 bit 5, switches the kana / small letters in the monitor).
  const K80 = {
    Digit1: [0, 0], Digit3: [0, 1], Digit5: [0, 2], Digit7: [0, 3], Digit9: [0, 4], Minus: [0, 5],
    Digit2: [1, 0], Digit4: [1, 1], Digit6: [1, 2], Digit8: [1, 3], Digit0: [1, 4],
    KeyQ: [2, 0], KeyE: [2, 1], KeyT: [2, 2], KeyU: [2, 3], KeyO: [2, 4], Equal: [2, 5],
    KeyW: [3, 0], KeyR: [3, 1], KeyY: [3, 2], KeyI: [3, 3], KeyP: [3, 4],
    KeyA: [4, 0], KeyD: [4, 1], KeyG: [4, 2], KeyJ: [4, 3], KeyL: [4, 4],
    KeyS: [5, 0], KeyF: [5, 1], KeyH: [5, 2], KeyK: [5, 3], Semicolon: [5, 4],
    KeyZ: [6, 0], KeyC: [6, 1], KeyB: [6, 2], KeyM: [6, 3], Period: [6, 4], CapsLock: [6, 5],
    KeyX: [7, 0], KeyV: [7, 1], KeyN: [7, 2], Comma: [7, 3], Slash: [7, 4],
    ShiftLeft: [8, 0], Backspace: [8, 1], Delete: [8, 1], Insert: [8, 1, 1], ArrowRight: [8, 3], ArrowLeft: [8, 3, 1], Enter: [8, 4], NumpadEnter: [8, 4], ShiftRight: [8, 5],
    Home: [9, 0], End: [9, 0, 1], Space: [9, 1], ArrowDown: [9, 2], ArrowUp: [9, 2, 1], Escape: [9, 3], Pause: [9, 3],
  };
  const NAMES80 = [
    ['1', '3', '5', '7', '9', '-', 'G2', 'G4'],
    ['2', '4', '6', '8', '0', 'G1', 'G3', 'G5'],
    ['Q', 'E', 'T', 'U', 'O', '=', 'G7', 'G9'],
    ['W', 'R', 'Y', 'I', 'P', 'G6', 'G8', 'G10'],
    ['A', 'D', 'G', 'J', 'L', 'G0', 'G12', 'G14'],
    ['S', 'F', 'H', 'K', ';', 'G11', 'G13', 'G15'],
    ['Z', 'C', 'B', 'M', '.', 'SML', 'G17', 'G19'],
    ['X', 'V', 'N', ',', '/', 'G16', 'G18', 'G20'],
    ['SHIFT', 'DEL', '', '→', 'CR', 'SHIFT', 'G22', 'G24'],
    ['HOME', 'SPACE', '↓', 'BREAK', '', 'G21', 'G23', 'G25'],
  ];
  // keys made with SHIFT (the screen keyboard's names): name -> [row, bit] of the key under it
  const COMBO80 = { '↑': [9, 2], '←': [8, 3], CLR: [9, 0], INST: [8, 1] };
  // what the MZ-80K makes with SHIFT on the digit and sign keys (SP-1002's table), for the English keyboard: by the character
  const CHAR80 = {};
  const plain80 = { '-': [0, 5], '=': [2, 5], ';': [5, 4], '.': [6, 4], ',': [7, 3], '/': [7, 4] };
  const shifted80 = { '!': [0, 0], '#': [0, 1], '%': [0, 2], "'": [0, 3], ')': [0, 4], '+': [0, 5], '"': [1, 0], '$': [1, 1], '&': [1, 2], '(': [1, 3],
    '<': [2, 0], '_': [2, 1], ']': [2, 2], '@': [2, 3], ':': [2, 4], '*': [2, 5], '>': [3, 0], '[': [3, 1], '\\': [3, 2], '?': [3, 3], '^': [3, 4] };
  for (let d = 0; d < 10; d++) CHAR80[String(d)] = d === 0 ? [1, 4, false] : d & 1 ? [0, (d - 1) >> 1, false] : [1, (d >> 1) - 1, false];
  for (const c in plain80) CHAR80[c] = [plain80[c][0], plain80[c][1], false];
  for (const c in shifted80) CHAR80[c] = [shifted80[c][0], shifted80[c][1], true];
  function lookup80(code) { return K80[code] || null; }
  g.MZKEYS80K = { K: K80, NAMES: NAMES80, COMBO: COMBO80, ARROW_NUM: {}, lookup: lookup80, CHAR: CHAR80, US_CHAR_CODES, US_KANA: {}, TAP_CODES: new Set(), SHIFT: [8, 0] };

  // ---- the MZ-700 (2026-12-10): rows 0..9, 8 bits, as the MZ-80K (8255 port A bits 0-3 / port B, 0 = down), with its
  //   own matrix (MAME's mz700 input ports; the characters from the user's monitor ROM's key table at 0AC9h, 16 bytes a
  //   row, normal then SHIFT).  Four cursor keys of their own (row 7), DEL (SHIFT: HOME), INST (SHIFT: CLR), SHIFT row 8
  //   bit 0, CTRL bit 6, BREAK bit 7, F1-F5 in row 9.  英数 (row 0 bit 4) switches kana / letters in the monitor; the names
  //   GRAPH (row 0 bit 6) and カナ (bit 7) are MAME's and the ROM's guesses, not checked on a real Japanese keyboard.
  //   CTRL has no PC key (the browser keeps Ctrl+W etc.); the screen keyboard has it.
  const K700 = {
    Enter: [0, 0], NumpadEnter: [0, 0], Quote: [0, 1], Semicolon: [0, 2], KanaMode: [0, 4], Lang1: [0, 4], CapsLock: [0, 4], Equal: [0, 5],
    AltLeft: [0, 6], AltRight: [0, 6],
    Backslash: [1, 3], BracketRight: [1, 4], BracketLeft: [1, 5], KeyZ: [1, 6], KeyY: [1, 7],
    KeyX: [2, 0], KeyW: [2, 1], KeyV: [2, 2], KeyU: [2, 3], KeyT: [2, 4], KeyS: [2, 5], KeyR: [2, 6], KeyQ: [2, 7],
    KeyP: [3, 0], KeyO: [3, 1], KeyN: [3, 2], KeyM: [3, 3], KeyL: [3, 4], KeyK: [3, 5], KeyJ: [3, 6], KeyI: [3, 7],
    KeyH: [4, 0], KeyG: [4, 1], KeyF: [4, 2], KeyE: [4, 3], KeyD: [4, 4], KeyC: [4, 5], KeyB: [4, 6], KeyA: [4, 7],
    Digit8: [5, 0], Digit7: [5, 1], Digit6: [5, 2], Digit5: [5, 3], Digit4: [5, 4], Digit3: [5, 5], Digit2: [5, 6], Digit1: [5, 7],
    Period: [6, 0], Comma: [6, 1], Digit9: [6, 2], Digit0: [6, 3], Space: [6, 4], Minus: [6, 5], IntlRo: [6, 6], IntlYen: [6, 7],
    Slash: [7, 0], ArrowLeft: [7, 2], ArrowRight: [7, 3], ArrowDown: [7, 4], ArrowUp: [7, 5],
    Backspace: [7, 6], Delete: [7, 6], Home: [7, 6, 1], Insert: [7, 7], End: [7, 7, 1],
    ShiftLeft: [8, 0], ShiftRight: [8, 0], Escape: [8, 7], Pause: [8, 7],
    F1: [9, 7], F2: [9, 6], F3: [9, 5], F4: [9, 4], F5: [9, 3],
  };
  const NAMES700 = [
    ['CR', ':', ';', '', '英数', '=', 'GRAPH', 'カナ'],
    ['', '', '', ')', '(', '@', 'Z', 'Y'],
    ['X', 'W', 'V', 'U', 'T', 'S', 'R', 'Q'],
    ['P', 'O', 'N', 'M', 'L', 'K', 'J', 'I'],
    ['H', 'G', 'F', 'E', 'D', 'C', 'B', 'A'],
    ['8', '7', '6', '5', '4', '3', '2', '1'],
    ['.', ',', '9', '0', 'SPACE', '-', '+', '*'],
    ['/', '?', '←', '→', '↓', '↑', 'DEL', 'INST'],
    ['SHIFT', '', '', '', '', '', 'CTRL', 'BREAK'],
    ['', '', '', 'F5', 'F4', 'F3', 'F2', 'F1'],
  ];
  const COMBO700 = { HOME: [7, 6], CLR: [7, 7] };
  // the characters, for the English keyboard (the ROM's table: SHIFT + 1-8 ! " # $ % & ' [, 9 ], . >, , <, / _, * \)
  const CHAR700 = {};
  const plain700 = { '-': [6, 5], '=': [0, 5], ';': [0, 2], ':': [0, 1], '/': [7, 0], '?': [7, 1], '.': [6, 0], ',': [6, 1],
    '@': [1, 5], '(': [1, 4], ')': [1, 3], '+': [6, 6], '*': [6, 7] };
  const shifted700 = { '!': [5, 7], '"': [5, 6], '#': [5, 5], '$': [5, 4], '%': [5, 3], '&': [5, 2], "'": [5, 1], '[': [5, 0],
    ']': [6, 2], '>': [6, 0], '<': [6, 1], '_': [7, 0], '\\': [6, 7] };
  for (let d = 0; d < 10; d++) CHAR700[String(d)] = d === 0 ? [6, 3, false] : d === 9 ? [6, 2, false] : [5, 8 - d, false];
  for (const c in plain700) CHAR700[c] = [plain700[c][0], plain700[c][1], false];
  for (const c in shifted700) CHAR700[c] = [shifted700[c][0], shifted700[c][1], true];
  function lookup700(code) { return K700[code] || null; }
  g.MZKEYS700 = { K: K700, NAMES: NAMES700, COMBO: COMBO700, ARROW_NUM: {}, lookup: lookup700, CHAR: CHAR700, US_CHAR_CODES, US_KANA: {}, TAP_CODES: new Set(['KanaMode', 'Lang1']), SHIFT: [8, 0] };
  if (typeof module !== 'undefined' && module.exports) { module.exports = g.MZKEYS; module.exports.MZKEYS80K = g.MZKEYS80K; module.exports.MZKEYS700 = g.MZKEYS700; }
})(typeof globalThis !== 'undefined' ? globalThis : this);
