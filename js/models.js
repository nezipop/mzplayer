// models.js -- the machines the player knows: one row a model, one row a family (2026-12-10).
//   A model is what the 機種 menu offers; a family is the models that share one IPL ROM, one S-OS row in the ROM card,
//   and one kind of tape (Tape.guessModel answers with a family).  New machines (MZ-80K / 1200, then MZ-700) are meant
//   to come in as new rows here, each with its own core, instead of more `model === ...` tests in ui.js.
//
//   model row:  id, name (shown), family, cpuHz (the CPU clock: every "seconds of the MZ's time" is taken from it),
//               core ('mz' = mz.js, the MZ-80B / MZ-2000 / MZ-2200 machine; 'mz80k' = mz80k.js, the MZ-80K / MZ-1200;
//               'mz700' = mz700.js, the MZ-700 (the 80K core with its differences)),
//               art (the start screen's picture; null = none yet: the plain black screen),
//               hidden (optional: not in the 機種 menu; the id of the model used in its place, for a saved setting or state)
//   family row: id, name (short, "MZ-2000 / 2200"), longName ("MZ-2000 / MZ-2200"), model (the model a switch to this
//               family picks), iplSlot (media key and store key 'rom:' + iplSlot), romKey (the S-OS row: 'rom:sos' + romKey,
//               element ids 'sos' + romKey + ...), monitor (the machine's own monitor, taken when it is chosen; null =
//               the one the user chose), sosVer (the high byte of S-OS SWORD's #VER code), monName (the monitor's name in
//               the BASIC that S-OS runs on), basicName (that BASIC, for the messages)
//               A family without iplSlot (the MZ-80K family) starts from the user's monitor ROM instead of an IPL: its
//               ROM rows are monSlot (the monitor, 4 KB) and cgSlot (the character ROM, 2 KB; the MZ-700's 4 KB).
//               monName: the monitor's name in the messages.  IPL_FAMILIES = the families with an IPL (the IPL / S-OS rows
//               of the ROM card).
(function (g) {
  'use strict';
  const FAMILIES = [
    { id: 'mz2000', name: 'MZ-2000 / 2200', longName: 'MZ-2000 / MZ-2200', model: 'mz2000', iplSlot: 'ipl', romKey: '2000', monitor: null,
      sosVer: 0x11, monName: 'MZ-1Z001M', basicName: 'MZ-1Z001 など' },
    { id: 'mz80b', name: 'MZ-80B', longName: 'MZ-80B', model: 'mz80b', iplSlot: 'ipl80b', romKey: '80b', monitor: 'green',
      sosVer: 0x10, monName: 'SB-1520', basicName: 'SB-5520' },
    { id: 'mz80k', name: 'MZ-80K / 1200', longName: 'MZ-80K / MZ-1200', model: 'mz80k', monSlot: 'mon80k', cgSlot: 'cg80k', monitor: null, monName: 'SP-1002 など', cgSize: 2048 },
    { id: 'mz700', name: 'MZ-700', longName: 'MZ-700', model: 'mz700', monSlot: 'mon700', cgSlot: 'cg700', monitor: null, monName: '1Z-013A など', cgSize: 4096 },
  ];
  const MODELS = [
    { id: 'mz2000', name: 'MZ-2000', family: 'mz2000', cpuHz: 4000000, core: 'mz', art: 'img/machine/mz2000.jpg' },
    { id: 'mz2200', name: 'MZ-2200', family: 'mz2000', cpuHz: 4000000, core: 'mz', art: 'img/machine/mz2200.jpg' },
    { id: 'mz80b', name: 'MZ-80B', family: 'mz80b', cpuHz: 4000000, core: 'mz', art: 'img/machine/mz80b.jpg' },
    { id: 'mz80k', name: 'MZ-80K', family: 'mz80k', cpuHz: 2000000, core: 'mz80k', art: 'img/machine/mz80k.jpg' },
    { id: 'mz1200', name: 'MZ-1200', family: 'mz80k', cpuHz: 2000000, core: 'mz80k', art: 'img/machine/mz80k.jpg', hidden: 'mz80k' },   // (2026-12-10, 作者: not offered, no software of its own; kept for later)
    { id: 'mz700', name: 'MZ-700', family: 'mz700', cpuHz: 3579545, core: 'mz700', art: 'img/machine/mz700.jpg' },
  ];
  const MENU = MODELS.filter(m => !m.hidden);              // the 機種 menu
  const IPL_FAMILIES = FAMILIES.filter(f => f.iplSlot);
  const MON_FAMILIES = FAMILIES.filter(f => f.monSlot);   // the 80K line: a monitor ROM and a character ROM of the user's
  const byId = {}, famById = {};
  for (const m of MODELS) byId[m.id] = m;
  for (const f of FAMILIES) famById[f.id] = f;
  const DEFAULT = 'mz2000';
  const MZModels = {
    DEFAULT, MODELS, MENU, FAMILIES, IPL_FAMILIES, MON_FAMILIES,
    usable: id => byId[id] ? byId[id].hidden || id : DEFAULT, // the model to run for a saved id (a hidden one: its stand-in; unknown: the default)
    core: id => (byId[id] || byId[DEFAULT]).core,             // 'mz', 'mz80k' or 'mz700'
    get: id => byId[id] || null,                              // the model row (null: not known)
    name: id => byId[id] ? byId[id].name : id,                // the name shown ('MZ-2000'); an unknown id as it is
    family: id => byId[id] ? byId[id].family : null,          // model id -> family id
    fam: id => famById[id] || famById[byId[id] ? byId[id].family : ''] || null,   // a family (or a model's family) row
    cpuHz: id => (byId[id] || byId[DEFAULT]).cpuHz,
  };
  g.MZModels = MZModels;
  if (typeof module !== 'undefined' && module.exports) module.exports = { MZModels };
})(typeof globalThis !== 'undefined' ? globalThis : this);
