# Live Threat Map

A lightweight, self-hosted live threat map designed for SOC wallboard displays and public web access. Built with a zero-dependency Go backend (serving Server-Sent Events and embedded static assets) and an HTML5 Canvas + `d3-geo` frontend with bundled offline map geometry.

## Key Features

- **Zero Disk Storage**: Strictly in-memory polling and SSE fan-out. No database, no log files, and no IP address storage.
- **2D & 3D Wireframe Map**: Crisp glowing cyan 2D (`geoNaturalEarth1`) and 3D orthographic wireframe coastlines on deep obsidian by default, with dirty-rect backdrop restoration and automatic fallback to an ultra-light 3D dot-matrix globe on low-power SOC displays.
- **Cloudflare Radar Integration**: Polls free Cloudflare Radar Layer 3 and Layer 7 top attack origin-to-destination country pairs in memory on a shared timer, seamlessly falling back to a realistic weighted global corridor pool if unconfigured or unreachable.
- **Self-Contained & Tiny**: Multi-stage `scratch` Docker image containing a single static Go binary (`~15 MB` RAM at idle, `read_only: true`).

## Quick Install (VPS)

Run the interactive installer on any Linux VPS with Git (it will also offer to install Docker if missing):

```bash
curl -fsSL https://raw.githubusercontent.com/pdalmao/threat-map/main/install.sh | bash
```

You can also run it non-interactively via environment variables:

```bash
PORT=8080 CLOUDFLARE_API_TOKEN="your_token" \
  curl -fsSL https://raw.githubusercontent.com/pdalmao/threat-map/main/install.sh | bash
```

## Quick Start (Docker Compose)

1. Copy the example environment file if you wish to customise settings:

   ```bash
   cp .env.example .env
   ```

2. Build and start the container:

   ```bash
   docker compose up -d --build
   ```

3. Open `http://localhost:8080` in your browser.

## Display Query Parameters

For wallboard monitors or kiosk browsers, you can control the initial view via query parameters:

- `?mode=3d` — Start in 3D globe mode instead of 2D.
- `?cycle=0` / `?cycle=30` — Disable periodic 2D ↔ 3D view cycling, or set the interval in seconds (default `30`, minimum `5`; also toggleable via the top-right **AUTO** button).
- `?ticker=0` — Hide the bottom-left `Source → Destination` ticker.
- `?key=0` — Hide the bottom-right colour key.
- `?perf=low` / `?perf=high` — Force low-power mode (`1080p`, unlocked FPS unless capped via `?fps=`, fewer concurrent arcs, single impact ripples, and 3D dot-matrix globe) or full 4K 60 FPS wireframe rendering; defaults to `auto`, which detects low-power hardware and steps down automatically if frame times rise.
- `?fps=30` — Cap the render frame rate (`10`–`60`) to reduce CPU load on low-power SOC TV screens or kiosk displays.
- `?stats=1` — Show a top-left live performance overlay (FPS, JS draw time, active tier/globe mode, resolution, and dirty-rect percentage) for testing throttled browsers or TVs.
- `?xmas=1` / `?xmas=0` — Force the festive Christmas theme (red/green palette, flying Santa sleighs, twinkling top fairy lights, and gentle falling snow) on or off; enabled automatically from 1 December to 25 December.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8080` | HTTP listen port |
| `CLOUDFLARE_API_TOKEN` | *(empty)* | Optional free Cloudflare API token with `Account / Radar / Read` permission |
| `RADAR_POLL_INTERVAL` | `5m` | Shared polling interval for Cloudflare Radar |
| `RADAR_CACHE_TTL` | `30m` | Maximum age before stale Radar data falls back to the built-in pool |
| `PING_RATE_MIN` | `3.0` | Minimum background arc emission rate (events/sec) |
| `PING_RATE_MAX` | `5.0` | Maximum background arc emission rate (events/sec) |
| `MAX_SSE_CLIENTS` | `200` | Maximum concurrent SSE viewers |

## Obtaining a Free Cloudflare Radar Token

1. Sign in to the Cloudflare dashboard and open **My Profile → API Tokens**.
2. Create a custom token with **Account → Radar → Read** permission.
3. Set `CLOUDFLARE_API_TOKEN` in `.env` and restart the container.

*(Note: The optional Splunk / firewall webhook ingest handler has been archived in `extras/splunk-ingest/` to keep the default runtime even lighter.)*

## Reverse Proxy & Cloudflare Tunnel

The SSE stream (`/api/stream`) emits live events and sends `: ping` keepalives every 15 seconds. Ensure response buffering is disabled in your reverse proxy (`X-Accel-Buffering: no` is already set by the server):

- **Nginx**: `proxy_buffering off; proxy_read_timeout 3600s;`
- **Caddy / Cloudflare Tunnel**: Streams Server-Sent Events cleanly out of the box.

## Local Development

```bash
make test    # Build frontend and run Go unit/integration tests with -race
make build   # Produce ./threat-map static binary
```
