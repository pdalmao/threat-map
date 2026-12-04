//go:build ignore

package server

import (
	"bytes"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"threat-map/internal/geo"
)

const (
	maxIngestBodyBytes = 64 * 1024
	maxIngestBatchSize = 50
)

// IngestFunc injects a validated (src, dst) ISO-2 pair into the live stream.
type IngestFunc func(src, dst string)

type ingestHandler struct {
	token  string
	inject IngestFunc
}

type rawPair map[string]json.RawMessage

type splunkEnvelope struct {
	Result json.RawMessage `json:"result"`
}

func newIngestHandler(token string, inject IngestFunc) http.Handler {
	return &ingestHandler{
		token:  strings.TrimSpace(token),
		inject: inject,
	}
}

func (h *ingestHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if h.token == "" {
		http.NotFound(w, r)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !authorisedBearer(r.Header.Get("Authorization"), h.token) {
		http.Error(w, "unauthorised", http.StatusUnauthorized)
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxIngestBodyBytes)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		http.Error(w, "request body too large or unreadable", http.StatusBadRequest)
		return
	}

	pairs, err := parseIngestPayload(body)
	if err != nil || len(pairs) == 0 {
		http.Error(w, "invalid payload or no valid country pairs", http.StatusBadRequest)
		return
	}

	for _, pair := range pairs {
		h.inject(pair[0], pair[1])
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusAccepted)
	_, _ = fmt.Fprintf(w, `{"accepted":%d}`, len(pairs))
}

func authorisedBearer(header, expected string) bool {
	if expected == "" {
		return false
	}
	const prefix = "Bearer "
	if len(header) <= len(prefix) || !strings.EqualFold(header[:len(prefix)], prefix) {
		return false
	}
	provided := strings.TrimSpace(header[len(prefix):])
	return subtle.ConstantTimeCompare([]byte(provided), []byte(expected)) == 1
}

func parseIngestPayload(body []byte) ([][2]string, error) {
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		return nil, errors.New("empty payload")
	}

	// Batch JSON array: [{"src":"CN","dst":"GB"}, ...]
	if trimmed[0] == '[' {
		var items []rawPair
		if err := json.Unmarshal(trimmed, &items); err != nil {
			return nil, err
		}
		if len(items) > maxIngestBatchSize {
			return nil, errors.New("batch exceeds maximum size")
		}
		return extractValidPairs(items), nil
	}

	if trimmed[0] != '{' {
		return nil, errors.New("expected JSON object or array")
	}

	// Check for Splunk Alert Webhook envelope: {"result": {...}}
	var env splunkEnvelope
	if err := json.Unmarshal(trimmed, &env); err == nil && len(bytes.TrimSpace(env.Result)) > 0 && string(bytes.TrimSpace(env.Result)) != "null" {
		resTrimmed := bytes.TrimSpace(env.Result)
		if resTrimmed[0] == '[' {
			var items []rawPair
			if err := json.Unmarshal(resTrimmed, &items); err != nil {
				return nil, err
			}
			if len(items) > maxIngestBatchSize {
				return nil, errors.New("batch exceeds maximum size")
			}
			return extractValidPairs(items), nil
		}
		var item rawPair
		if err := json.Unmarshal(resTrimmed, &item); err != nil {
			return nil, err
		}
		return extractValidPairs([]rawPair{item}), nil
	}

	// Single generic JSON object
	var item rawPair
	if err := json.Unmarshal(trimmed, &item); err != nil {
		return nil, err
	}
	return extractValidPairs([]rawPair{item}), nil
}

func extractValidPairs(items []rawPair) [][2]string {
	out := make([][2]string, 0, len(items))
	for _, item := range items {
		srcRaw, okSrcKey := pickStringField(item, "src", "src_country", "source")
		dstRaw, okDstKey := pickStringField(item, "dst", "dst_country", "destination")
		if !okSrcKey || !okDstKey {
			continue
		}
		src, okSrc := geo.NormaliseCountry(srcRaw)
		dst, okDst := geo.NormaliseCountry(dstRaw)
		if !okSrc || !okDst {
			continue
		}
		out = append(out, [2]string{src, dst})
	}
	return out
}

func pickStringField(obj rawPair, keys ...string) (string, bool) {
	for _, target := range keys {
		for k, raw := range obj {
			if strings.EqualFold(k, target) {
				var s string
				if err := json.Unmarshal(raw, &s); err == nil {
					return s, true
				}
			}
		}
	}
	return "", false
}
