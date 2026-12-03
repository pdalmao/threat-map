# Live Threat Map

A lightweight, self-hosted live threat map designed for SOC wallboard displays and public web access. Built with a zero-dependency Go backend (serving Server-Sent Events and embedded static assets) and an HTML5 Canvas + `d3-geo` frontend with bundled offline map geometry.

## Key Features

- **Zero Disk Storage**: Strictly in-memory polling and SSE fan-out. No database, no log files, and no IP address storage.
- **2D Flat Map & 3D Globe Toggle**: Full-bleed dark cyan/emerald 2D `geoNaturalEarth1` map by default, with a one-click toggle to an interactive auto-rotating 3D orthographic globe.
- **Cloudflare Radar Integration**: Polls free Cloudflare Radar Layer 3 and Layer 7 top attack origin-to-destination country pairs in memory on a shared timer, seamlessly falling back to a realistic weighted global corridor pool if unconfigured or unreachable.
- **Optional Anonymised Splunk / Firewall Webhook**: Disabled by default (`404`). When enabled with `INGEST_TOKEN`, accepts Bearer-authenticated JSON or native Splunk Alert Webhook payloads, extracts **only** validated ISO 3166-1 alpha-2 country codes, discards all other fields, and blends arcs identically into the live stream.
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
- `?perf=low` / `?perf=high` — Force low-power full-4K stylised mode (`hybrid` style, 24 FPS, minimal RAM with no offscreen backdrop bitmap) or full-detail vector rendering; defaults to `auto`, which detects low-power hardware and steps down automatically if frame times rise.
- `?style=auto|vector|hybrid|wireframe|scanline|dots|minimal` — Override the map visual style for previewing or permanent wallboard use (`auto` uses `vector` normally and `hybrid` in low-power mode; all stylised modes render at native 4K resolution with no offscreen backdrop bitmap).
  - `hybrid`: Crisp vector coastlines + faint interior borders in 2D, paired with the holographic dot-matrix 3D globe.
  - `wireframe`: Glowing cyan tactical coastlines and borders on pure obsidian (2D & 3D, zero landmass fill).
  - `scanline`: Horizontal radar scanline landmass shading in 2D + latitude-banded dot-matrix 3D globe.
  - `dots`: Screen-space hexagonal honeycomb dot-matrix in 2D + holographic dot-matrix 3D globe.
  - `minimal`: Clean dark landmasses and coastline strokes with no interior borders or grid lines.
- `?fps=30` — Cap the render frame rate (`10`–`60`) to reduce CPU load on low-power SOC TV screens or kiosk displays.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8080` | HTTP listen port |
| `CLOUDFLARE_API_TOKEN` | *(empty)* | Optional free Cloudflare API token with `Account / Radar / Read` permission |
| `RADAR_POLL_INTERVAL` | `5m` | Shared polling interval for Cloudflare Radar |
| `RADAR_CACHE_TTL` | `30m` | Maximum age before stale Radar data falls back to the built-in pool |
| `INGEST_TOKEN` | *(empty)* | Bearer token enabling `POST /api/ingest`; empty disables the endpoint (`404`) |
| `PING_RATE_MIN` | `3.0` | Minimum background arc emission rate (events/sec) |
| `PING_RATE_MAX` | `5.0` | Maximum background arc emission rate (events/sec) |
| `MAX_SSE_CLIENTS` | `200` | Maximum concurrent SSE viewers |

## Obtaining a Free Cloudflare Radar Token

1. Sign in to the Cloudflare dashboard and open **My Profile → API Tokens**.
2. Create a custom token with **Account → Radar → Read** permission.
3. Set `CLOUDFLARE_API_TOKEN` in `.env` and restart the container.

## Optional Splunk Alert Webhook (Country Codes Only)

To feed anonymised country-level traffic from your firewall via Splunk without exposing IP addresses:

1. Generate a strong random token and set `INGEST_TOKEN` in `.env`.
2. In Splunk, run a scheduled alert using `iplocation` to resolve only the ISO-2 country code before sending:

   ```spl
   index=firewall action=blocked
   | iplocation src_ip
   | rename CountryCode as src_country
   | eval dst_country="GB"
   | where isnotnull(src_country) AND len(src_country)=2
   | stats count by src_country, dst_country
   | fields src_country, dst_country
   ```

   *(Adjust `dst_country` to your network's ISO-2 code or resolve `dest_ip` similarly if needed.)*

3. Configure the Splunk **Webhook** alert action to `POST` to `https://your-domain.example/api/ingest` with header `Authorization: Bearer <INGEST_TOKEN>`.

You can also post generic JSON directly:

```bash
curl -X POST http://localhost:8080/api/ingest \
  -H "Authorization: Bearer YOUR_INGEST_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"src":"JP","dst":"GB"}'
```

Batches of up to 50 pairs (`[{"src":"US","dst":"DE"}, ...]`) are also supported.

## Reverse Proxy & Cloudflare Tunnel

The SSE stream (`/api/stream`) emits live events and sends `: ping` keepalives every 15 seconds. Ensure response buffering is disabled in your reverse proxy (`X-Accel-Buffering: no` is already set by the server):

- **Nginx**: `proxy_buffering off; proxy_read_timeout 3600s;`
- **Caddy / Cloudflare Tunnel**: Streams Server-Sent Events cleanly out of the box.

## Local Development

```bash
make test    # Build frontend and run Go unit/integration tests with -race
make build   # Produce ./threat-map static binary
```
