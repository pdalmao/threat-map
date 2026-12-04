# Archived Splunk / Webhook Ingest Handler

This folder preserves the optional `POST /api/ingest` handler (`ingest.go`, marked with `//go:build ignore` so it adds zero bytes to the main binary).

## Restoring `/api/ingest`

1. Move `ingest.go` back to `internal/server/ingest.go` and remove the `//go:build ignore` build tag.
2. Restore `IngestToken` (`INGEST_TOKEN`) in `internal/config/config.go` and `Emitter.Inject(src, dst string)` in `internal/feed/emitter.go`.
3. Wire `IngestToken` and `Inject` into `server.Options` and register `mux.Handle("/api/ingest", newIngestHandler(opts.IngestToken, opts.Inject))` in `internal/server/server.go` and `main.go`.

## Splunk Alert Webhook Setup (Country Codes Only)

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
