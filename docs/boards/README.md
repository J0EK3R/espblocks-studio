# Boards

The four boards of ESPBlocks Studio side by side. This page, the card texts in the editor's **Choose your hardware** dialog and the
spec table of every board page are generated from [`boards.json`](boards.json) (facts) and [`bench-results.json`](bench-results.json)
(measurements) by `node scripts/boards-docs.js --write`; `npm run build` fails when they are out of date.

<!-- BEGIN overview -->
| Board | Chip | Cores | Flash | PSRAM | Free heap | Speed score |
| --- | --- | --- | --- | --- | --- | --- |
| [iot:bit](iotbit.md) | ESP32-D0WD-V3 | 2 at 240 MHz | 8 MB | none | 126 KB | 100 |
| [Matrix-bit](matrixbit.md) | ESP32-D0WDQ6-V3? | 2 at 240 MHz | 8 MB? | none | not measured | not measured |
| [Fox:bit](foxbit.md) | ESP32-D0WD-V3 | 2 at 240 MHz | 4 MB | none | 126 KB | 100 |
| [Web-bit V2](webbitv2.md) | ESP32-S2FN4R2? | 1 at 240 MHz | 4 MB? | 2 MB? | not measured | not measured |
<!-- END overview -->

The cards show the documented values. A question mark after a value in the table above means: not confirmed on a real board yet (module
marking, photo or vendor data); the board page says so in its "How sure" column.
"Free heap" is the RAM a program can use after the ESPBlocks runtime was loaded; "not measured" means nobody ran the benchmark on that board.

## Boards

* [iot:bit](iotbit.md) - ESP32, 8 MB flash, OLED and three RGB LEDs, the default board.
* [Matrix-bit](matrixbit.md) - ESP32, mPython compatible, OLED; pin map assumed from the iot:bit, **not tested on a board**.
* [Fox:bit](foxbit.md) - ESP32, 4 MB flash, 7x5 RGB LED matrix, no OLED.
* [Web-bit V2](webbitv2.md) - ESP32-S2 (one core, no Bluetooth), 5x5 RGB LED matrix, native USB.

## How the speed score is measured

The score is **measured on the board**, not calculated from the data sheet: cores times clock would be a wrong number here, because
MicroPython runs a block program on one core only and flash, cache and memory timing differ between the ESP32 and the ESP32-S2.

* The benchmark is [`runtime/bench/bench.py`](../../runtime/bench/bench.py), plain MicroPython, nothing is written to the board.
  Four kernels: an integer loop (100000 iterations), a float loop (100000), list / dict / string work (1000 items) and method calls
  with attribute access (50000 iterations).
* Every kernel runs once to warm up and then five times; the median of the five times counts. The benchmark is run several times per
  board (see `runs` in `bench-results.json`); the median of the runs counts and the lowest and highest single-run score are shown on
  the board page.
* Wireless is switched off while it runs, nothing else runs on the board (the user program is not started).
* **Score** = 100 times the geometric mean of the four speed ratios `time(iot:bit) / time(board)`. The iot:bit is the reference
  (score 100) because it is the board the studio was built on; higher is faster. Two significant figures. Only one core is used,
  a second core adds nothing to a MicroPython block program.
* **Free heap** is `gc.mem_free()` after `gc.collect()` with the ESPBlocks runtime (`espbits.api`) imported.
* The numbers describe MicroPython v1.29.0 of the build named in `bench-results.json`; another firmware gives other numbers.
* A board that was not measured shows "not measured". No value is estimated from a sister board.

To measure a board yourself: `mpremote connect <port> run runtime/bench/bench.py` and send the printed `BENCH_RESULT` line to the maintainers.

[Back to the documentation](../../README.md)
