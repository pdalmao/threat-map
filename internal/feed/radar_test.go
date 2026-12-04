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
	l3 := []Corridor{
		{Src: "US", Dst: "GB", Weight: 3.0, Kind: KindL3},
		{Src: "CN", Dst: "JP", Weight: 2.0, Kind: KindL3},
	}
	l7 := []Corridor{
		{Src: "US", Dst: "GB", Weight: 1.5, Kind: KindL7},
		{Src: "DE", Dst: "FR", Weight: 4.0, Kind: KindL7},
	}
	l3Extra := []Corridor{
		{Src: "US", Dst: "GB", Weight: 1.0, Kind: KindL3},
	}

	merged := MergeCorridors(l3, l7, l3Extra)
	if len(merged) != 4 {
		t.Fatalf("expected 4 distinct (src, dst, kind) corridors, got %d", len(merged))
	}
	if merged[0].Src != "US" || merged[0].Dst != "GB" || merged[0].Kind != KindL3 || merged[0].Weight != 4.0 {
		t.Fatalf("expected merged L3 weight 4.0 for US->GB, got %+v", merged[0])
	}
	if merged[2].Src != "US" || merged[2].Dst != "GB" || merged[2].Kind != KindL7 || merged[2].Weight != 1.5 {
		t.Fatalf("expected separate L7 weight 1.5 for US->GB, got %+v", merged[2])
	}
}

func TestPoller_FallbackAndRefresh(t *testing.T) {
	// Empty token uses fallback seamlessly.
	emptyPoller := NewPoller("", time.Minute, 5*time.Minute)
	if st := emptyPoller.Status(); st.Source != "fallback" || st.PolledAt != "" {
		t.Fatalf("expected fallback status with empty PolledAt, got %+v", st)
	}
	gotFallback := emptyPoller.Corridors()
	if len(gotFallback) != len(FallbackCorridors()) {
		t.Fatalf("expected fallback pool length %d, got %d", len(FallbackCorridors()), len(gotFallback))
	}
	for _, c := range gotFallback {
		if !c.Fallback {
			t.Fatalf("expected fallback corridor to have Fallback=true, got %+v", c)
		}
		if c.Kind != KindL3 && c.Kind != KindL7 {
			t.Fatalf("expected valid Kind on fallback corridor, got %+v", c)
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
	if st := poller.Status(); st.Source != "fallback" || st.PolledAt != "" {
		t.Fatalf("expected fallback status prior to refresh, got %+v", st)
	}
	poller.refresh(context.Background())

	if st := poller.Status(); st.Source != "radar" || st.PolledAt == "" {
		t.Fatalf("expected radar status with PolledAt after refresh, got %+v", st)
	} else if _, parseErr := time.Parse(time.RFC3339, st.PolledAt); parseErr != nil {
		t.Fatalf("expected valid RFC3339 PolledAt, got %q: %v", st.PolledAt, parseErr)
	}

	corridors := poller.Corridors()
	if len(corridors) != 2 {
		t.Fatalf("expected 2 distinct layer corridors (L3 and L7), got %+v", corridors)
	}
	if corridors[0].Kind != KindL3 || corridors[0].Weight != 5.1 || corridors[1].Kind != KindL7 || corridors[1].Weight != 5.1 {
		t.Fatalf("unexpected L3/L7 corridors: %+v", corridors)
	}

	// Stale cache beyond TTL falls back automatically.
	poller.mu.Lock()
	poller.updatedAt = time.Now().Add(-10 * time.Minute)
	poller.mu.Unlock()
	if got := poller.Corridors(); len(got) != len(FallbackCorridors()) {
		t.Fatalf("expected fallback after TTL expiry, got %d corridors", len(got))
	}
	if st := poller.Status(); st.Source != "fallback" || st.PolledAt == "" {
		t.Fatalf("expected fallback status with preserved PolledAt after TTL expiry, got %+v", st)
	}
}
