package server

import (
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"threat-map/internal/feed"
)

const (
	clientBufferSize  = 32
	heartbeatInterval = 15 * time.Second
)

// Hub fans out live threat events to connected Server-Sent Events clients.
type Hub struct {
	maxClients int

	mu      sync.RWMutex
	clients map[chan []byte]struct{}
}

// NewHub constructs an SSE Hub enforcing a maximum concurrent client limit.
func NewHub(maxClients int) *Hub {
	if maxClients <= 0 {
		maxClients = 200
	}
	return &Hub{
		maxClients: maxClients,
		clients:    make(map[chan []byte]struct{}),
	}
}

// ClientCount returns the number of currently connected SSE subscribers.
func (h *Hub) ClientCount() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.clients)
}

// Broadcast serialises ev as an SSE frame and delivers it non-blockingly to all clients.
func (h *Hub) Broadcast(ev feed.Event) {
	payload, err := json.Marshal(ev)
	if err != nil {
		return
	}
	frame := make([]byte, 0, len(payload)+8)
	frame = append(frame, "data: "...)
	frame = append(frame, payload...)
	frame = append(frame, "\n\n"...)

	h.mu.RLock()
	defer h.mu.RUnlock()

	for ch := range h.clients {
		select {
		case ch <- frame:
		default:
			// Drop frames for slow consumers rather than stalling the live stream.
		}
	}
}

// ServeHTTP handles GET /api/stream SSE connections.
func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}

	ch, registered := h.register()
	if !registered {
		http.Error(w, "stream capacity reached", http.StatusServiceUnavailable)
		return
	}
	defer h.unregister(ch)

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	// Flush an initial comment so proxies open the stream immediately.
	_, _ = w.Write([]byte(": connected\n\n"))
	flusher.Flush()

	if r.Method == http.MethodHead {
		return
	}

	heartbeat := time.NewTicker(heartbeatInterval)
	defer heartbeat.Stop()

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case frame, open := <-ch:
			if !open {
				return
			}
			if _, err := w.Write(frame); err != nil {
				return
			}
			flusher.Flush()
		case <-heartbeat.C:
			if _, err := w.Write([]byte(": ping\n\n")); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

func (h *Hub) register() (chan []byte, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if len(h.clients) >= h.maxClients {
		return nil, false
	}
	ch := make(chan []byte, clientBufferSize)
	h.clients[ch] = struct{}{}
	return ch, true
}

func (h *Hub) unregister(ch chan []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if _, exists := h.clients[ch]; exists {
		delete(h.clients, ch)
		close(ch)
	}
}
