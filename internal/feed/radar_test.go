package feed

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestParseRadarResponse_StringNumericAndFiltering(t *testing.T) {
	body := `{
		"success": true,
		"errors": [],
		"result": {
			"top_0": [
				{"originCountryAlpha2": "us", "targetCountryAlpha2": "gb", "value": "3.602177"},
				{"originCountryAlpha2": "CN", "targetCountryAlpha2": "DE", "value": 2.5},
				{"originCountryAlpha2": "ZZ", "targetCountryAlpha2": "US", "value": "1.2"},
				{"originCountryAlpha2": "", "targetCountryAlpha2": "FR", "value": "0.9"}
			]
		}
	}`

	corridors, err := ParseRadarResponse(strings.NewReader(body))
	if err != nil {
		t.Fatalf("ParseRadarResponse returned error: %v", err)
	}
	if len(corridors) != 2 {
		t.Fatalf("expected 2 valid corridors, got %d", len(corridors))
	}
	if corridors[0].Fallback || corridors[1].Fallback {
		t.Fatalf("expected parsed Radar corridors to have Fallback=false, got %+v", corridors)
	}
	if corridors[0].Src != "US" || corridors[0].Dst != "GB" || corridors[0].Weight < 3.6 {
		t.Fatalf("unexpected first corridor: %+v", corridors[0])
	}
	if corridors[1].Src != "CN" || corridors[1].Dst != "DE" || corridors[1].Weight != 2.5 {
		t.Fatalf("unexpected second corridor: %+v", corridors[1])
	}
}

func TestMergeCorridors(t *testing.T) {
	l3 := []Corridor{{Src: "US", Dst: "GB", Weight: 3.0}, {Src: "CN", Dst: "JP", Weight: 2.0}}
	l7 := []Corridor{{Src: "US", Dst: "GB", Weight: 1.5}, {Src: "DE", Dst: "FR", Weight: 4.0}}

	merged := MergeCorridors(l3, l7)
	if len(merged) != 3 {
		t.Fatalf("expected 3 merged corridors, got %d", len(merged))
	}
	if merged[0].Src != "US" || merged[0].Dst != "GB" || merged[0].Weight != 4.5 {
		t.Fatalf("expected merged weight 4.5 for US->GB, got %+v", merged[0])
	}
}

func TestPoller_FallbackAndRefresh(t *testing.T) {
	// Empty token uses fallback seamlessly.
	emptyPoller := NewPoller("", time.Minute, 5*time.Minute)
	gotFallback := emptyPoller.Corridors()
	if len(gotFallback) != len(FallbackCorridors()) {
		t.Fatalf("expected fallback pool length %d, got %d", len(FallbackCorridors()), len(gotFallback))
	}
	for _, c := range gotFallback {
		if !c.Fallback {
			t.Fatalf("expected fallback corridor to have Fallback=true, got %+v", c)
		}
	}

	// Mock Radar server returning L3 and L7 data.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-radar-token" {
			http.Error(w, "unauthorised", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"success": true,
			"result": {
				"top_0": [
					{"originCountryAlpha2": "JP", "targetCountryAlpha2": "AU", "value": "5.1"}
				]
			}
		}`))
	}))
	defer srv.Close()

	poller := NewPoller("test-radar-token", time.Hour, 5*time.Minute)
	poller.SetBaseURL(srv.URL)
	poller.refresh(context.Background())

	corridors := poller.Corridors()
	if len(corridors) != 1 || corridors[0].Src != "JP" || corridors[0].Dst != "AU" || corridors[0].Weight != 10.2 {
		t.Fatalf("expected merged JP->AU weight 10.2, got %+v", corridors)
	}

	// Stale cache beyond TTL falls back automatically.
	poller.mu.Lock()
	poller.updatedAt = time.Now().Add(-10 * time.Minute)
	poller.mu.Unlock()
	if got := poller.Corridors(); len(got) != len(FallbackCorridors()) {
		t.Fatalf("expected fallback after TTL expiry, got %d corridors", len(got))
	}
}
