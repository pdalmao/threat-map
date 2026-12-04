package feed

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"threat-map/internal/geo"
)

const defaultRadarBaseURL = "https://api.cloudflare.com"

// flexFloat unmarshals either a JSON number or a quoted decimal string.
type flexFloat float64

func (f *flexFloat) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" || trimmed == "null" {
		*f = 0
		return nil
	}
	if strings.HasPrefix(trimmed, `"`) && strings.HasSuffix(trimmed, `"`) {
		s, err := strconv.Unquote(trimmed)
		if err != nil {
			return err
		}
		if s == "" {
			*f = 0
			return nil
		}
		v, err := strconv.ParseFloat(s, 64)
		if err != nil {
			return err
		}
		*f = flexFloat(v)
		return nil
	}
	v, err := strconv.ParseFloat(trimmed, 64)
	if err != nil {
		return err
	}
	*f = flexFloat(v)
	return nil
}

type radarResponse struct {
	Success bool `json:"success"`
	Result  struct {
		Top0 []struct {
			OriginCountryAlpha2 string    `json:"originCountryAlpha2"`
			TargetCountryAlpha2 string    `json:"targetCountryAlpha2"`
			Value               flexFloat `json:"value"`
		} `json:"top_0"`
	} `json:"result"`
}

// ParseRadarResponse parses a Cloudflare Radar top attacks JSON response into validated corridors.
func ParseRadarResponse(r io.Reader) ([]Corridor, error) {
	var payload radarResponse
	dec := json.NewDecoder(io.LimitReader(r, 1<<20))
	if err := dec.Decode(&payload); err != nil {
		return nil, err
	}
	if !payload.Success {
		return nil, errors.New("radar response reported success=false")
	}

	out := make([]Corridor, 0, len(payload.Result.Top0))
	for _, item := range payload.Result.Top0 {
		src, okSrc := geo.NormaliseCountry(item.OriginCountryAlpha2)
		dst, okDst := geo.NormaliseCountry(item.TargetCountryAlpha2)
		if !okSrc || !okDst {
			continue
		}
		w := float64(item.Value)
		if w <= 0 {
			w = 0.1
		}
		out = append(out, Corridor{
			Src:    src,
			Dst:    dst,
			Weight: w,
		})
	}
	return out, nil
}

// MergeCorridors combines multiple corridor slices, summing weights for matching (src, dst, kind) tuples.
func MergeCorridors(groups ...[]Corridor) []Corridor {
	type pairKey struct {
		src  string
		dst  string
		kind string
	}
	weights := make(map[pairKey]float64)
	order := make([]pairKey, 0)

	for _, group := range groups {
		for _, c := range group {
			kind := c.Kind
			if kind == "" {
				kind = KindL3
			}
			k := pairKey{src: c.Src, dst: c.Dst, kind: kind}
			if _, exists := weights[k]; !exists {
				order = append(order, k)
			}
			weights[k] += c.Weight
		}
	}

	merged := make([]Corridor, 0, len(order))
	for _, k := range order {
		merged = append(merged, Corridor{
			Src:    k.src,
			Dst:    k.dst,
			Weight: weights[k],
			Kind:   k.kind,
		})
	}
	return merged
}

// Poller periodically fetches Layer 3 and Layer 7 attack pairs from Cloudflare Radar
// into an in-memory snapshot, falling back seamlessly to the weighted global pool.
type Poller struct {
	token        string
	pollInterval time.Duration
	cacheTTL     time.Duration
	baseURL      string
	client       *http.Client

	mu        sync.RWMutex
	snapshot  []Corridor
	updatedAt time.Time
}

// NewPoller creates an in-memory Cloudflare Radar poller.
func NewPoller(token string, pollInterval, cacheTTL time.Duration) *Poller {
	return &Poller{
		token:        strings.TrimSpace(token),
		pollInterval: pollInterval,
		cacheTTL:     cacheTTL,
		baseURL:      defaultRadarBaseURL,
		client: &http.Client{
			Timeout: 10 * time.Second,
		},
	}
}

// SetBaseURL overrides the Radar API base URL (used for tests).
func (p *Poller) SetBaseURL(baseURL string) {
	p.baseURL = strings.TrimRight(baseURL, "/")
}

// Start polls immediately when a token is configured, then refreshes on PollInterval.
func (p *Poller) Start(ctx context.Context) {
	if p.token == "" {
		log.Println("feed: CLOUDFLARE_API_TOKEN unset; using weighted global corridor pool")
		return
	}

	p.refresh(ctx)

	ticker := time.NewTicker(p.pollInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			p.refresh(ctx)
		}
	}
}

// Status describes whether the feed is currently using a fresh Cloudflare Radar snapshot
// or the built-in global fallback pool, along with the last successful poll timestamp.
type Status struct {
	Source   string `json:"source"`
	PolledAt string `json:"polled_at,omitempty"`
}

// Status returns the current feed source and the last successful Radar poll timestamp.
func (p *Poller) Status() Status {
	p.mu.RLock()
	hasSnapshot := len(p.snapshot) > 0
	updatedAt := p.updatedAt
	p.mu.RUnlock()

	polledAt := ""
	if !updatedAt.IsZero() {
		polledAt = updatedAt.UTC().Format(time.RFC3339)
	}
	if hasSnapshot && time.Since(updatedAt) <= p.cacheTTL {
		return Status{
			Source:   "radar",
			PolledAt: polledAt,
		}
	}
	return Status{
		Source:   "fallback",
		PolledAt: polledAt,
	}
}

// Corridors returns the current active weighted corridor pool.
func (p *Poller) Corridors() []Corridor {
	p.mu.RLock()
	snapshot := p.snapshot
	updatedAt := p.updatedAt
	p.mu.RUnlock()

	if len(snapshot) > 0 && time.Since(updatedAt) <= p.cacheTTL {
		out := make([]Corridor, len(snapshot))
		copy(out, snapshot)
		return out
	}
	return FallbackCorridors()
}

func (p *Poller) refresh(ctx context.Context) {
	l3, errL3 := p.fetchLayer(ctx, "layer3")
	l7, errL7 := p.fetchLayer(ctx, "layer7")

	merged := MergeCorridors(l3, l7)
	if len(merged) == 0 {
		if errL3 != nil || errL7 != nil {
			log.Printf("feed: radar refresh failed (l3=%v, l7=%v); retaining cache or fallback", errL3, errL7)
		}
		return
	}

	p.mu.Lock()
	p.snapshot = merged
	p.updatedAt = time.Now()
	p.mu.Unlock()
	log.Printf("feed: refreshed %d corridors from Cloudflare Radar", len(merged))
}

func (p *Poller) fetchLayer(ctx context.Context, layer string) ([]Corridor, error) {
	url := fmt.Sprintf("%s/client/v4/radar/attacks/%s/top/attacks?dateRange=1d&limit=30&format=json", p.baseURL, layer)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+p.token)
	req.Header.Set("Accept", "application/json")

	resp, err := p.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("unexpected status %d", resp.StatusCode)
	}
	corridors, err := ParseRadarResponse(resp.Body)
	if err != nil {
		return nil, err
	}
	kind := KindL3
	if layer == "layer7" {
		kind = KindL7
	}
	for i := range corridors {
		corridors[i].Kind = kind
	}
	return corridors, nil
}
