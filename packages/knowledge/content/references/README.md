# Schematic drafting references

`schematics.json` is a curated catalog of real schematics that a design-review critic can look at when it judges
the *drafting quality* of a schematic: layout, flow and readability, not whether the circuit is correct. Only URLs and
metadata are committed. The files are fetched and rendered at runtime into the user's local data dir.

## What it holds

There are 47 entries: 25 positive and 22 negative. Many entries carry more than one category, so these counts overlap.

| category | positive | negative |
|---|---|---|
| converter | 7 | 6 |
| usb-pd | 4 | 2 |
| mcu-simple | 9 | 7 |
| mcu-complex | 3 | 5 |
| hierarchy | 4 | 3 |
| analog | 4 | 3 |
| battery | 3 | 3 |
| motor | 2 | 5 |
| style-guide | 3 | 0 |

Each entry has these fields:
- `pages` (1-based PDF pages) and, where the drawing fills only part of the page, a `crop` given as page fractions.
- `lessons`, which are concrete and visible. For negatives they name the faults.
- `license` and `author`.

Some pairs are especially useful to show side by side:
- **LM5176 buck-boost:** `ti-lm5176evm-hp` (wired power stage) against `pd-brick-stusb4500-lm5176` (the same IC
  drawn as label soup by a schematic generator). This is the closest match to what our own agents produce.
- **Olin Lathrop's common-emitter amplifier:** `se28251-ce-amp-scrambled` against `se28251-ce-amp-redrawn`.
- **ESP32 capstone board:** `se772184-esp32-capstone` against `se772184-esp32-capstone-redrawn`, a KiCad 9 redraw
  close to our harness's style.
- **ESP32 hotplate:** `se701486-esp32-hotplate-blocky` against `se701486-esp32-hotplate-redrawn`. The redraw is
  "better, not perfect", and its lessons say so.
- **Horowitz and Hill Appendix E:** `xcircuit-badschem` against `xcircuit-goodschem-hh`.

## How it was chosen

Every entry was downloaded on 2026-11-29 and its listed pages were rendered at 80 dpi, plus higher-resolution
crops where the text was small. Each rendered image was viewed and judged by eye. We rejected candidates that were
merely popular: famous open designs often ended up as negatives (Arduino Uno R3, BeagleBone Black, MNT Reform 2,
VESC, ODrive, SimpleFOC). We also rejected pages that are poor for reasons other than drafting, such as rotated or
low-resolution figures in a user guide (TPS25750EVM, LMR33630EVM), because they would teach the wrong lesson.

## Licensing

The repository is public. We commit links and our own lesson text, not the files.
- **TI EVM guides, PJRC (Teensy) and Horowitz and Hill (Cambridge University Press, hosted by opencircuitdesign.com):**
  vendor or publisher copyright.
- **Raspberry Pi documents (`rp2040-hw-design`, `rpi-pico`, `rpi-cm4-io-board`):** CC-BY-ND-4.0. Showing a crop
  locally is fine, but never commit a crop.
- **`gsutherland-schematic-style-guide`:** CC-BY-NC-SA-4.0.
- **License unknown:** `beaglebone-black` (the repo has no LICENSE file) and `pjrc-teensy-audio-revd2`.
- **Stack Exchange images:** CC-BY-SA-3.0 or 4.0, depending on the post date.
- **Everything else:** open-hardware licenses, recorded per entry.

## Gaps

- **Motor positives:** both are TI DRV8305 boards. We found no open-source motor or ESC design clean enough to be a
  positive. The open ones are all negatives.
- **Converters:** there are no ADI/Linear, MPS, Richtek or ST demo manuals. Their sites failed under curl (HTTP/2
  errors or timeouts). There is no boost-only positive (the only boost entry is the MIC2253 negative) and no
  hierarchical converter design.
- **MCU boards:** there is no ATtiny or STM32G0 board, and no OpenMV. Crazyflie returned 403.
- **Analog:** there is no ADI EVAL board.
- **Negatives with no example:** a bad hierarchical root sheet is covered only by MNT Reform 2 (sheets without pins)
  and ODrive. There is no USB-PD negative drawn by a human; the two PD negatives are a generated sheet and a
  GOST-style sheet.
- **Style guides:** several well-known written guides were unreachable: Autodesk's blog returned 403, TU Delft's server
  hung, the Southampton guide sits behind a login, and Codidact is behind Cloudflare. The three included cover the
  main rules.

## URL fragility

- **TI** (`https://www.ti.com/lit/pdf/<litnum>`) is stable, but TI revises its guides. A new revision can move the
  schematic to another page, so the fetcher should check that a page holds a schematic, for example by testing the
  extracted text for "Schematic".
- **GitHub raw URLs** are pinned to commit SHAs and are stable.
- **`datasheets.raspberrypi.com`, `docs.arduino.cc`, the SparkFun and Adafruit CDNs, and `pjrc.com`** are not
  versioned. Their files can change or move, and page numbers in the Raspberry Pi datasheets can shift.
- **Stack Exchange:**
  - Image URLs (`i.sstatic.net`) are stable.
  - The answer pages themselves return 403 to curl, so use `api.stackexchange.com` or a browser fetch.
  - Three images are GIFs (`format: "gif"`) and need converting before rendering.
- **`mnt-reform2-motherboard30`** points to a raw `.kicad_sch` at a pinned commit. There is no published PDF, so it
  needs the whole sheet set fetched and exported with `bin/kicad-cli sch export pdf` at runtime.
- **The personal blog (`blog.poly.nomial.co.uk`) and opencircuitdesign.com** are single-maintainer sites and the
  most likely to disappear.
