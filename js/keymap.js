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
    // row 11: GRPH SFT-LOCK SHIFT カナ
    AltLeft: [11, 0], ControlLeft: [11, 0], CapsLock: [11, 1], ShiftLeft: [11, 2], ShiftRight: [11, 2],
    KanaMode: [11, 3], AltRight: [11, 3], ControlRight: [11, 3], Lang1: [11, 3], NonConvert: [11, 0], Convert: [11, 3],
  };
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
  function lookup(code, arrowNum) {
    if (arrowNum && ARROW_NUM[code]) return ARROW_NUM[code];
    return K[code] || null;
  }
  g.MZKEYS = { K, NAMES, ARROW_NUM, lookup };
  if (typeof module !== 'undefined' && module.exports) module.exports = g.MZKEYS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
