package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os/signal"
	"syscall"
	"time"

	"threat-map/internal/config"
	"threat-map/internal/feed"
	"threat-map/internal/server"
	"threat-map/web"
)

func main() {
	cfg := config.Load()

	webFS, err := web.Assets()
	if err != nil {
		log.Fatalf("failed to load embedded frontend assets: %v", err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	poller := feed.NewPoller(cfg.CloudflareAPIToken, cfg.RadarPollInterval, cfg.RadarCacheTTL)
	hub := server.NewHub(cfg.MaxSSEClients)
	emitter := feed.NewEmitter(poller, cfg.PingRateMin, cfg.PingRateMax, hub.Broadcast)

	go poller.Start(ctx)
	go emitter.Start(ctx)

	handler := server.NewHandler(server.Options{
		Hub:         hub,
		IngestToken: cfg.IngestToken,
		Inject:      emitter.Inject,
		Status:      poller.Status,
		WebFS:       webFS,
	})

	// WriteTimeout is intentionally left at 0 so long-lived SSE streams remain open.
	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			log.Printf("server shutdown error: %v", err)
		}
	}()

	log.Printf("threat-map listening on :%s", cfg.Port)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("server error: %v", err)
	}
}
