<a href="https://nfsu.cc"><img src="docs/media/banner.png" alt="Un Skyline azul en Olympic City de noche, corriendo en Chrome" width="100%"></a>

# Need for Speed Underground, recompilado a WebAssembly

Need for Speed Underground (PC, 2003) corriendo en una pestaña del navegador. No hay emulador: cada función de `Speed.exe` se tradujo a C por adelantado y se compiló a WebAssembly, y lo que el juego usa de Windows y DirectX 9 se reescribió sobre WebGPU, Web Audio y Web Workers.

Se juega en **[nfsu.cc](https://nfsu.cc)**. Funciona en computadora y celular, con teclado, control o táctil.

[English](README.md)

## Cómo funciona

[`tools/recomp/lift.py`](tools/recomp/lift.py) lee el exe con pefile y Capstone y escribe una función de C por cada función x86, 13,764 en total. Los registros y flags son variables locales de C que solo se guardan en llamadas y salidas, así que clang se puede ahorrar casi todo el trabajo de flags. Las llamadas indirectas pasan por una tabla de dirección a función. Si el traductor encuentra una instrucción que no conoce, deja un trap que imprime la dirección en vez de adivinar.

Para revisar el resultado, [`difftest.py`](tools/recomp/difftest.py) corre cada función traducida junto a Unicorn con entradas al azar y compara registros, la pila x87 y la memoria. Coinciden 5,802 de las 5,805 funciones alcanzables.

Un detalle curioso: el motor de sonido carga código x86 desde sus bancos `.abk` mientras corre, así que el traductor nunca lo ve en el exe. Una segunda pasada saca 79 módulos de código de los 106 bancos y también los traduce.

Los arreglos al juego son parches chicos en `tools/recomp/patches_*.py`, cada uno ligado a la dirección de `Speed.exe` que toca.

Del lado del navegador, [`host/`](host) reemplaza a Windows en C. D3D9 dibuja con WebGPU (WebGL 2 si no hay WebGPU), DirectInput lee teclado, control y táctil, DirectSound suena con Web Audio, y los hilos del juego son Web Workers que comparten un `SharedArrayBuffer`. El build completo pesa 42 MB de wasm. En celular se carga partido: primero los 9.5 MB que corren antes del menú y el resto después. Los archivos del juego están en Cloudflare R2 en pedazos comprimidos y solo se bajan cuando el juego los abre.

Más detalle en [ARCHITECTURE.md](ARCHITECTURE.md) y en estos artículos: [recompilación estática](https://nfsu.cc/blog/es/recompilacion-estatica-x86-a-webassembly.html), [DirectX 9 sobre WebGPU](https://nfsu.cc/blog/es/directx-9-y-windows-sobre-webgpu.html), [alojar 2 GB en R2](https://nfsu.cc/blog/es/alojar-un-juego-de-2-gb-en-cloudflare-r2-tiempo-de-carga.html). Las notas de RE por sistema (física, cámara, rivales, pistas, sonido...) están en [`docs/re/`](docs/re/README.md) y en [nfsu.cc/re](https://nfsu.cc/re/es/index.html).

## Capturas

| | |
|---|---|
| ![Olympic City de noche](docs/media/olympic-city.webp) | ![El launcher](docs/media/launcher.png) |
| Olympic City, como salió en 2003 | El launcher |
| ![Selección de coche](docs/media/garage.png) | ![En celular, con controles táctiles](docs/media/phone.webp) |
| Los menús originales | En celular |

## Notas

- Dos versiones: **Original 2003** es el juego como salió, **Remaster** agrega bloom, bordes suavizados y pintura más nítida. <kbd>F4</kbd> cambia entre las dos.
- Trae el soundtrack completo.
- Las partidas se guardan en tu navegador (IndexedDB). El launcher las respalda y las restaura.

## Problemas conocidos

- En Android de gama baja tarda de 10 a 12 segundos en llegar al menú.
- Algunos iPhone se quedan en la pantalla de carga. Lo estoy revisando.

Si falla en tu dispositivo, abre un issue con el celular o navegador que usaste.

## Compilar

Necesitas tu propia copia del juego. `pc/Speed.exe` y `game/` no están en el repo, y `build/`, `dist/`, `web/out/` se generan.

```sh
.venv/bin/python tools/recomp/build.py web   # traduce y compila
tools/serve.py                               # sirve en :5180
node tools/webcheck.mjs --route              # prueba de arranque en Chrome headless
```

## Estructura

- [`tools/recomp`](tools/recomp): el traductor, el diff tester y los parches
- [`host`](host): Windows, DirectX y sonido para el navegador
- [`web`](web): la página, el launcher y los controles táctiles
- [`census`](census): todas las funciones de `Speed.exe`, con nombre
- [`docs/re`](docs/re): una nota por sistema del juego

---

<sub>Proyecto de fans, hecho a partir de una copia comprada del juego. `Speed.exe` y los archivos del juego no están en este repositorio. Sin relación con Electronic Arts ni respaldo de su parte. Need for Speed es una marca de Electronic Arts Inc.</sub>
