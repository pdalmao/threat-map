package server

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"threat-map/internal/feed"
)

func TestIngest_DisabledReturns404(t *testing.T) {
	hub := NewHub(10)
	h := NewHandler(Options{
		Hub:         hub,
		IngestToken: "",
		Inject:      func(string, string) {},
	})

	req := httptest.NewRequest(http.MethodPost, "/api/ingest", strings.NewReader(`{"src":"US","dst":"GB"}`))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 when ingest disabled, got %d", rec.Code)
	}
}

func TestIngest_AuthAndPayloads(t *testing.T) {
	var mu sync.Mutex
	var injected [][2]string

	hub := NewHub(10)
	h := NewHandler(Options{
		Hub:         hub,
		IngestToken: "secret-token",
		Inject: func(src, dst string) {
			mu.Lock()
			defer mu.Unlock()
			injected = append(injected, [2]string{src, dst})
		},
	})

	cases := []struct {
		name       string
		auth       string
		body       string
		wantStatus int
		wantCount  int
	}{
		{
			name:       "missing auth",
			auth:       "",
			body:       `{"src":"US","dst":"GB"}`,
			wantStatus: http.StatusUnauthorized,
		},
		{
			name:       "wrong token",
			auth:       "Bearer wrong",
			body:       `{"src":"US","dst":"GB"}`,
			wantStatus: http.StatusUnauthorized,
		},
		{
			name:       "single generic object strips extra fields",
			auth:       "Bearer secret-token",
			body:       `{"src":"cn","dst":"gb","src_ip":"198.51.100.1"}`,
			wantStatus: http.StatusAccepted,
			wantCount:  1,
		},
		{
			name:       "splunk webhook envelope",
			auth:       "Bearer secret-token",
			body:       `{"sid":"scheduler_1","result":{"src_country":"jp","dst_country":"de","src_ip":"203.0.113.5"}}`,
			wantStatus: http.StatusAccepted,
			wantCount:  1,
		},
		{
			name:       "batch array filters invalid codes",
			auth:       "Bearer secret-token",
			body:       `[{"src":"US","dst":"FR"},{"src":"ZZ","dst":"GB"}]`,
			wantStatus: http.StatusAccepted,
			wantCount:  1,
		},
		{
			name:       "no valid pairs returns 400",
			auth:       "Bearer secret-token",
			body:       `{"src":"ZZ","dst":"GB"}`,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "malformed json returns 400",
			auth:       "Bearer secret-token",
			body:       `{not-json`,
			wantStatus: http.StatusBadRequest,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			mu.Lock()
			injected = nil
			mu.Unlock()

			req := httptest.NewRequest(http.MethodPost, "/api/ingest", strings.NewReader(tc.body))
			if tc.auth != "" {
				req.Header.Set("Authorization", tc.auth)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)

			if rec.Code != tc.wantStatus {
				t.Fatalf("status=%d, want %d (body=%s)", rec.Code, tc.wantStatus, rec.Body.String())
			}

			if tc.wantStatus == http.StatusAccepted {
				var resp struct {
					Accepted int `json:"accepted"`
				}
				if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
					t.Fatalf("invalid json response: %v", err)
				}
				if resp.Accepted != tc.wantCount {
					t.Fatalf("accepted=%d, want %d", resp.Accepted, tc.wantCount)
				}
				mu.Lock()
				gotLen := len(injected)
				mu.Unlock()
				if gotLen != tc.wantCount {
					t.Fatalf("injected=%d, want %d", gotLen, tc.wantCount)
				}
			}
		})
	}
}

func TestSSEHub_BroadcastAndMaxClients(t *testing.T) {
	hub := NewHub(1)
	h := NewHandler(Options{
		Hub:         hub,
		IngestToken: "tok",
		Inject: func(src, dst string) {
			hub.Broadcast(feed.Event{S: src, D: dst})
		},
	})

	srv := httptest.NewServer(h)
	defer srv.Close()

	ctx1, cancel1 := context.WithCancel(context.Background())
	defer cancel1()

	req1, _ := http.NewRequestWithContext(ctx1, http.MethodGet, srv.URL+"/api/stream", nil)
	resp1, err := http.DefaultClient.Do(req1)
	if err != nil {
		t.Fatalf("failed to connect first SSE client: %v", err)
	}
	defer resp1.Body.Close()

	if resp1.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on first SSE client, got %d", resp1.StatusCode)
	}

	reader := bufio.NewReader(resp1.Body)
	// Read initial ": connected" comment line
	line, err := reader.ReadString('\n')
	if err != nil || !strings.HasPrefix(line, ": connected") {
		t.Fatalf("expected initial connected comment, got %q (err=%v)", line, err)
	}

	// Second client should get 503 because maxClients=1
	resp2, err := http.Get(srv.URL + "/api/stream")
	if err != nil {
		t.Fatalf("second client request failed: %v", err)
	}
	resp2.Body.Close()
	if resp2.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 when maxClients reached, got %d", resp2.StatusCode)
	}

	// Broadcast event and verify exact JSON frame
	hub.Broadcast(feed.Event{S: "US", D: "DE", K: feed.KindL3})

	deadline := time.Now().Add(2 * time.Second)
	var dataLine string
	for time.Now().Before(deadline) {
		l, readErr := reader.ReadString('\n')
		if readErr != nil {
			t.Fatalf("failed reading SSE line: %v", readErr)
		}
		if strings.HasPrefix(l, "data: ") {
			dataLine = strings.TrimSpace(l)
			break
		}
	}

	if dataLine != `data: {"s":"US","d":"DE","k":"l3"}` {
		t.Fatalf("unexpected SSE event line: %q", dataLine)
	}

	// Broadcast L7 event and verify exact JSON frame
	hub.Broadcast(feed.Event{S: "CN", D: "US", K: feed.KindL7})

	deadline = time.Now().Add(2 * time.Second)
	var l7Line string
	for time.Now().Before(deadline) {
		l, readErr := reader.ReadString('\n')
		if readErr != nil {
			t.Fatalf("failed reading L7 SSE line: %v", readErr)
		}
		if strings.HasPrefix(l, "data: ") {
			l7Line = strings.TrimSpace(l)
			break
		}
	}

	if l7Line != `data: {"s":"CN","d":"US","k":"l7"}` {
		t.Fatalf("unexpected L7 SSE event line: %q", l7Line)
	}
}

func TestHealthzAndSecurityHeaders(t *testing.T) {
	h := NewHandler(Options{Hub: NewHub(5)})
	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if rec.Body.String() != `{"status":"ok"}` {
		t.Fatalf("unexpected body: %q", rec.Body.String())
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("missing nosniff header")
	}
	if rec.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("missing Referrer-Policy header")
	}
}

func TestStatusEndpoint(t *testing.T) {
	h := NewHandler(Options{
		Hub: NewHub(5),
		Status: func() feed.Status {
			return feed.Status{
				Source:   "radar",
				PolledAt: "2026-12-04T17:30:00Z",
			}
		},
	})

	req := httptest.NewRequest(http.MethodGet, "/api/status", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("expected application/json Content-Type, got %q", ct)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("expected Cache-Control: no-store, got %q", cc)
	}

	var got feed.Status
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("failed decoding status JSON: %v", err)
	}
	if got.Source != "radar" || got.PolledAt != "2026-12-04T17:30:00Z" {
		t.Fatalf("unexpected status payload: %+v", got)
	}
}
