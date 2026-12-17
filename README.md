# Schwarzschild — a real-time black hole

An interactive black hole simulation for the browser: photons are ray-traced
through Schwarzschild spacetime pixel by pixel, lensing a procedural starfield
around a physically correct shadow, with a Doppler-beamed accretion disk.
Built with three.js and a custom GLSL ES 3.00 shader. (Work in progress —
see `docs/plans/2026-12-17-black-hole.md`.)

## Run

Requires Node ≥ 22. No other dependencies. ES modules cannot load from
`file://`, so serve the folder instead of double-clicking `index.html`:

```
node tools/serve.mjs
```

Then open <http://localhost:8123> (or pick a port: `node tools/serve.mjs 3000`).