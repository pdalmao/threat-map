package config

import (
	"os"
	"strconv"
	"strings"
	"time"
)

// Config holds runtime settings loaded from environment variables.
type Config struct {
	Port               string
	CloudflareAPIToken string
	RadarPollInterval  time.Duration
	RadarCacheTTL      time.Duration
	IngestToken        string
	PingRateMin        float64
	PingRateMax        float64
	MaxSSEClients      int
}

// Load reads environment variables and applies safe defaults.
func Load() Config {
	cfg := Config{
		Port:               getEnvString("PORT", "8080"),
		CloudflareAPIToken: strings.TrimSpace(os.Getenv("CLOUDFLARE_API_TOKEN")),
		RadarPollInterval:  getEnvDuration("RADAR_POLL_INTERVAL", 5*time.Minute),
		RadarCacheTTL:      getEnvDuration("RADAR_CACHE_TTL", 30*time.Minute),
		IngestToken:        strings.TrimSpace(os.Getenv("INGEST_TOKEN")),
		PingRateMin:        getEnvFloat("PING_RATE_MIN", 3.0),
		PingRateMax:        getEnvFloat("PING_RATE_MAX", 5.0),
		MaxSSEClients:      getEnvInt("MAX_SSE_CLIENTS", 200),
	}

	if cfg.RadarPollInterval <= 0 {
		cfg.RadarPollInterval = 5 * time.Minute
	}
	if cfg.RadarCacheTTL < cfg.RadarPollInterval {
		cfg.RadarCacheTTL = cfg.RadarPollInterval
	}
	if cfg.PingRateMin <= 0 {
		cfg.PingRateMin = 3.0
	}
	if cfg.PingRateMax < cfg.PingRateMin {
		cfg.PingRateMax = cfg.PingRateMin
	}
	if cfg.MaxSSEClients <= 0 {
		cfg.MaxSSEClients = 200
	}

	return cfg
}

func getEnvString(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func getEnvDuration(key string, fallback time.Duration) time.Duration {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	d, err := time.ParseDuration(v)
	if err != nil {
		return fallback
	}
	return d
}

func getEnvFloat(key string, fallback float64) float64 {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil {
		return fallback
	}
	return f
}

func getEnvInt(key string, fallback int) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return fallback
	}
	return n
}
