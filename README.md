# MK Noise Level Monitor

Volatile-memory indoor acoustic monitoring station and web dashboard tracking broadband $L_{Aeq}$ dB(A), Fast peak $L_{AFmax}$ dB(A), and building-transmitted `200 to 1,000 Hz` voice-band levels against room quiet pause baselines and TA Lärm Nr. 6.2 indoor reference values.

## Privacy and § 201 StGB design

- Raw PCM audio samples are processed strictly in volatile RAM over 2-second buffers and zeroed in place immediately after scalar decibel computation.
- Zero audio clips, waveforms, or spoken words are ever written to disk or sent over the network.
- Public session overlays carry only anonymized session categories (`Fitness Session`, `Pilates Session`, `Yoga Session`, `Functional Training`, `Mindfulness Session`, `Scheduled Session`).

## Components

- `daemon/` — Fedora Linux Python sensor daemon (`mk-noise`), ALSA digital gain lock, PipeWire active-call auto-pause, local SQLite WAL buffer, and localhost operator controls (`http://127.0.0.1:8765`).
- `worker/` — Cloudflare Worker + D1 SQLite API (`POST /api/v1/ingest`, `GET /api/v1/live`, `GET /api/v1/history`).
- `docs/` — Self-hosted static web dashboard using vendored `uPlot` (`Europe/Berlin` time axis).
