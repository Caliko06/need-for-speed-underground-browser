<a href="https://nfsu.cc"><img src="docs/media/banner.png" alt="A blue Skyline in Olympic City at night, running in Chrome" width="100%"></a>

# Need for Speed Underground, recompiled to WebAssembly

Need for Speed Underground (PC, 2003) running in a browser tab. There's no emulator involved: every function in `Speed.exe` was translated to C ahead of time and compiled to WebAssembly, and the bits of Windows and DirectX 9 the game talks to were rewritten on top of WebGPU, Web Audio and Web Workers.

Play it at **[nfsu.cc](https://nfsu.cc)**. Works on desktop and phones, with keyboard, gamepad or touch.

[Español](README.es.md)

## How it works

[`tools/recomp/lift.py`](tools/recomp/lift.py) reads the exe with pefile and Capstone and writes one C function per x86 function, 13,764 of them. Registers and flags are plain C locals that only get written back at calls and exits, so clang can throw most of the flag work away. Indirect calls go through an address-to-function table. If the lifter hits an instruction it doesn't handle, it emits a trap that prints the address instead of guessing.

To check the output, [`difftest.py`](tools/recomp/difftest.py) runs each lifted function next to Unicorn on random inputs and compares registers, the x87 stack and memory. 5,802 of the 5,805 reachable functions match.

One fun problem: the sound engine loads x86 code out of its `.abk` sound banks at runtime, so the lifter never sees that code in the exe. A second pass digs 79 code modules out of the 106 banks and lifts those too.

Fixes to the game are small patches in `tools/recomp/patches_*.py`, each one tied to the address in `Speed.exe` it touches.

On the browser side, [`host/`](host) is the Windows replacement in C. D3D9 draws through WebGPU (WebGL 2 if WebGPU isn't there), DirectInput reads keyboard, gamepad and touch, DirectSound plays through Web Audio, and the game's threads are Web Workers sharing a `SharedArrayBuffer`. The full build is 42 MB of wasm. Phones get a split build: the 9.5 MB that runs before the main menu loads first, the rest streams in after. Game files sit on Cloudflare R2 in compressed chunks and are only fetched when the game opens them.

More detail in [ARCHITECTURE.md](ARCHITECTURE.md) and in these write-ups: [static recompilation](https://nfsu.cc/blog/en/static-recompilation-x86-to-webassembly.html), [DirectX 9 on WebGPU](https://nfsu.cc/blog/en/directx-9-and-windows-on-webgpu.html), [hosting 2 GB on R2](https://nfsu.cc/blog/en/hosting-a-2-gb-game-on-cloudflare-r2-load-time.html). Per-subsystem RE notes (physics, camera, AI, tracks, audio...) are in [`docs/re/`](docs/re/README.md) and at [nfsu.cc/re](https://nfsu.cc/re/index.html).

## Screenshots

| | |
|---|---|
| ![Olympic City at night](docs/media/olympic-city.webp) | ![The launcher](docs/media/launcher.png) |
| Olympic City, as shipped in 2003 | The launcher |
| ![Car select](docs/media/garage.png) | ![On a phone, with touch controls](docs/media/phone.webp) |
| The original menus | On a phone |

## Notes

- Two versions: **Original 2003** is the game as it shipped, **Remaster** adds bloom, edge smoothing and sharper paint. <kbd>F4</kbd> switches between them.
- The full soundtrack is in.
- Saves stay in your browser (IndexedDB). The launcher can back them up and restore them.

## Known issues

- Low-end Android phones take 10 to 12 seconds to reach the main menu.
- Some iPhones never get past the loading screen. Still looking into it.

If it breaks on your device, open an issue with the phone or browser you used.

## Building

You need your own copy of the game. `pc/Speed.exe` and `game/` aren't in the repo, and `build/`, `dist/`, `web/out/` are generated.

```sh
.venv/bin/python tools/recomp/build.py web   # lift and compile
tools/serve.py                               # serve on :5180
node tools/webcheck.mjs --route              # boot check in headless Chrome
```

## Layout

- [`tools/recomp`](tools/recomp): the lifter, the diff tester and the patches
- [`host`](host): Windows, DirectX and sound for the browser
- [`web`](web): the page, launcher and touch controls
- [`census`](census): every function in `Speed.exe`, named
- [`docs/re`](docs/re): one note per game subsystem

---

<sub>Fan project, made from a bought copy of the game. `Speed.exe` and the game files are not in this repository. Not affiliated with or endorsed by Electronic Arts. Need for Speed is a trademark of Electronic Arts Inc.</sub>
