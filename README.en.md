# MZ-2K Player — MZ-80K / MZ-700 / MZ-80B / MZ-2000 / MZ-2200 Browser Player

[日本語](README.md) | English

MZ-2K Player runs software for the Sharp MZ-80K / MZ-700 / MZ-80B / MZ-2000 / MZ-2200 inside your web browser. Nothing to install: it works in browsers on PCs and smartphones (iPhone included).

**Play it here: https://nezipop.github.io/mzplayer/**

> **About the language:** the player's screens (menus, settings, help) are currently in Japanese only. This README is an English guide to it. If there are enough requests, an English version of the player itself will be considered.

**No Sharp IPL ROM, monitor ROM, character ROM or BASIC is included.** Programs for the MZ-2000 / MZ-2200 BASIC (MZ-1Z001) run on the bundled 2K BASIC, and you can also load your own copy of BASIC. Without any ROMs, the player boots with its own IPL (which starts disks and tapes the same way the real one does) and its own character set.

## Features
- Machines: MZ-80B / MZ-2000 / MZ-2200 (the per-model differences are reproduced: number of graphics planes, memory map, V-RAM window, tape control and so on), MZ-80K / MZ-700 (boots with your own monitor ROM, or with the player's own monitor if you have none)
- Disks: D88 and CPC DSK (4 drives; what is written stays in the browser and can be saved as D88)
- Tapes: MZT / MZF / M12 (any number joined into one tape), MTW (an MZT followed by a recording; the recorded part is played as a waveform, so custom tape formats load too), cassette recordings as WAV / MTI, and EmuZ-2200 CAS (converted to MZT on loading). The signal is generated with real-hardware timing, so BASIC `LOAD` and software with its own loaders work as is. Tape `SAVE`s can be taken out as MZT
- Memory images (.dat / .bin): run from an address you choose
- EmuZ-2000 TF-Edition states (.mze): resume from where they were saved
- Load a real IPL ROM / character ROM and the player boots and draws with it
- Display: 40 / 80 columns, colour / green monitor, inverted, MZ-80B 320×200. V-RAM wait states are close to values measured on real hardware (some G-RAM writes are still a little slower than the real machine)
- Scanlines (off / weak / strong): not drawn when the screen is shown small. "Save screen" PNGs follow the setting
- Sound: the speaker. Speed ×1 to ×16 (pitch stays the same at any speed)
- Software for S-OS "SWORD": SHEATH (S-OS compatible; S-OS itself is not needed). Tapes, .obj and S-OS disks (D88, also X1 .2D; drives 1-4 = A: to D:, read and write)
- 2K BASIC: a BASIC written for this player to behave like MZ-1Z001 (written in Z80, using only the manual and the observable behaviour as a guide; no Sharp code is used). Opening a BASIC program tape starts 2K BASIC and types `LOAD` and `RUN`. Tapes with machine code after the BASIC part also work. MZ-1Z002 (colour BASIC) programs run on 2K COLOR BASIC (COLOR, CCOLOR, BOX, PAINT, CIRCLE, ...). MZ-80B BASIC (SB-5520) programs run on 2K BASIC 80B (switching to the MZ-80B). The monitor command (`MON`) is not there yet
- Expansion: printer (see and save what BASIC `PRINT/P` etc. prints, as text), MZ-1R12 expansion SRAM (32 KB, kept in the browser; boots from it like the IPL does when it starts with 00h), MZ-1R13 kanji ROM board (load your own kanji ROM and dictionary ROM; MZ-2000 / MZ-2200)
- Cassette FF, APSS (find the start of a program), auto-play after rewinding and auto-rewind at the end (MZ-2000 / MZ-2200)
- Even with an IPL ROM loaded, boots from tape when drive 1 is empty and a tape is in (turn this off in the settings to wait at "Press F or C" like the real machine)
- PC keyboard: choose Japanese (JIS) layout or US layout (digits and symbols type what is printed on your keys)
- On-screen keyboard for phones (with a d-pad). Keys can be changed and saved per game; the demos come with the author's recommended keys
- Pause (Ctrl+Shift+P): stops the whole MZ. Nothing is drawn over the screen, so you can take a clean screenshot. "Save screen" saves just the MZ screen as PNG
- Save / load state: saves the whole MZ at that moment (CPU, memory, screen, 8253, FDC mid-operation, disk contents, tape position) and resumes from it. One quick slot + three slots (Ctrl+Shift+S / L for quick); export to a `.mz2ks` file to move to another device
- External gamepads: directions and buttons follow each game's keys. Start = pause, Select + L1 / R1 = quick save / load. The screen stays on while you play with a pad (Screen Wake Lock)
- Per-game settings: monitor, scanlines, dot shape, speed and pad buttons are remembered per game ("remember as this game's settings" in the settings). They switch in when the game starts and go back to your usual settings for other software
- Full screen: just the MZ screen, filling the display (PC, Android, iPad; not available in Safari on iPhone)
- Auto-save: saves to the "auto" slot every minute while playing and when you switch to another app or tab. Next time, "continue" takes you back (can be turned off)
- Backup: writes everything the browser keeps (ROMs, states, disk contents, settings, per-game keys) to one file (`.mz2kb`) and restores it. Asks the browser not to clear the storage (storage.persist)
- Demos: the author's own games "XELA BLADE", "WIREGATE", "LIMIT OVER", "Liebel Senki" (リーベル戦記), "TANUKI TUMBLE" and "ZEROLINE" (tape), the MZ-80K box-pushing puzzle "HAKOYA" (tape, [source](https://github.com/nezipop/hakoya)) and the MZ-700 side-scrolling shooter "STAR FORT" (tape, Ver 1.00, checked on EmuZ-700 and real hardware; [distribution](https://github.com/nezipop/starfort)), and its MZ-80K version "STAR FORT" (tape, Ver 1.01, not yet checked on real hardware; same distribution). Tap a title picture to play. From the BASIC row you can start 2K BASIC, 2K COLOR BASIC or 2K BASIC 80B right away

## How to use
The labels below are the Japanese ones you will see on screen.

1. Open a file with 「ファイルを開く」 (Open file), or drop it on the page. ZIP files can be opened as they are (the disks, tapes etc. inside are taken out; several disks go into drives 1, 2, ... in name order)
2. Choose the machine (機種) and use 「リセット…」 (Reset) → 「電源を入れ直す」 (Power cycle). It boots from the disk if there is one, otherwise from the tape
3. When you open a BASIC program tape, it asks whether to run it on 2K BASIC. To use your own BASIC instead, boot from your BASIC MZT, then insert the software tape and type `LOAD` and `RUN`
4. MZ-80K / MZ-700: choose it in 機種. Without a monitor ROM it boots the player's own monitor (MZP-80K / MZP-700); load your own monitor / character ROMs in the ROM section. When you open a tape, the machine loads and starts its first program once the monitor is up. BASIC programs need your own BASIC: boot from its MZT first, then `LOAD` and `RUN` (the player has no BASIC for the 80K / 700)

The page's 「使い方」 (How to use) section has more details (in Japanese).

## Storage and privacy
Files, ROMs and anything written to disks are stored only inside your browser (IndexedDB). Nothing is sent anywhere.

If something does not work, 「初期に戻す…」 (Reset to defaults) in the settings returns the settings, the last inserted disks and tapes and the open/closed sections to their first-visit state (ROMs, states, disk contents and per-game keys are kept).

## What has been checked
- Z80: passes every ZEXDOC / ZEXALL test
- Matched to values measured on a real MZ-2000 (8253 tick of 32.768 ms, CPU 4.000 MHz, screen blanking timing)
- States: running on after saving and running on after loading give bit-identical memory, screen, CPU and sound (checked during play, mid disk read and mid tape read)
- With the real IPL ROM and with the player's IPL, memory, screen and ports right after boot are the same
- Tested with commercial and doujin software, various DOSes (Disk BASIC, FDOS, Carry-DOS, TF-DOS, ...) and MZ-80B BASIC (SB-5510 / SB-5520)

## Hosting
Just put this folder on a web server (GitHub Pages etc.). No server configuration is needed.

## Contents
- `index.html` the page
- `js/z80.js` Z80 (all instructions, down to the undocumented flags)
- `js/models.js` the model table
- `js/mz.js` the machine (MZ-80B / MZ-2000 / MZ-2200: memory banking, 8255, PIO, display, V-RAM wait states)
- `js/mz80k.js` the MZ-80K / MZ-1200, `js/mz700.js` the MZ-700 (the 80K core with the 700's differences)
- `js/mon80k.js`, `js/mon700.js` the player's own monitors (MZP-80K / MZP-700), `js/font80k.js`, `js/font700.js` the 80K / 700 characters
- `js/basic2k.js` 2K BASIC, 2K COLOR BASIC, 2K BASIC 80B, `js/sheath.js` SHEATH (S-OS compatible)
- `js/pit8253.js` 8253, `js/fdc.js` FDC and D88 / DSK, `js/tape.js` tape deck and WAV reading
- `js/audio.js` sound, `js/font16.js` characters, `js/keymap.js` key mapping, `js/gamepad.js` gamepads, `js/store.js` storage, `js/state.js` states, `js/backup.js` backup, `js/zip.js` opening ZIPs, `js/ui.js` the page
- `tools/` tools that build the character set
- `demo/` the demo games (4 disks, 5 tapes)

## License
- Player program: MIT License (`LICENSE.txt`)
- Characters (`js/font16.js`): based on GNU Unifont JP, plus symbols drawn for this player. SIL Open Font License 1.1 (`FONT_LICENSE.txt`). No data from Sharp character ROMs is used
- Games in `demo/`: © 2026 nezipop (not covered by the MIT License)
- Machine illustrations in `img/machine/`: made by the author with an image-generation AI (Gemini) (logos and model names removed; the generator's watermark and provenance data (C2PA) are left as they are)

MZ-80K, MZ-700, MZ-80B, MZ-2000 and MZ-2200 are products of Sharp Corporation. This player is not affiliated with Sharp.

This player was made with the help of an AI (Claude).
