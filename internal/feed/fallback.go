package feed

// Attack kind constants carried into SSE event payloads.
const (
	KindL3 = "l3"
	KindL7 = "l7"
)

// Corridor represents a weighted origin-to-destination country pair.
type Corridor struct {
	Src      string
	Dst      string
	Weight   float64
	Kind     string
	Fallback bool
}

// fallbackCorridors provides realistic global internet traffic and attack corridors
// used seamlessly when Cloudflare Radar is unconfigured or temporarily unavailable.
var fallbackCorridors = []Corridor{
	{Src: "CN", Dst: "US", Weight: 8.5},
	{Src: "RU", Dst: "US", Weight: 6.4},
	{Src: "US", Dst: "GB", Weight: 5.2},
	{Src: "CN", Dst: "JP", Weight: 4.9},
	{Src: "BR", Dst: "US", Weight: 4.5},
	{Src: "RU", Dst: "DE", Weight: 4.3},
	{Src: "DE", Dst: "US", Weight: 4.1},
	{Src: "IN", Dst: "US", Weight: 3.9},
	{Src: "NL", Dst: "GB", Weight: 3.6},
	{Src: "CN", Dst: "SG", Weight: 3.5},
	{Src: "US", Dst: "DE", Weight: 3.4},
	{Src: "RU", Dst: "UA", Weight: 3.3},
	{Src: "VN", Dst: "US", Weight: 3.1},
	{Src: "KR", Dst: "JP", Weight: 2.9},
	{Src: "FR", Dst: "GB", Weight: 2.8},
	{Src: "ID", Dst: "SG", Weight: 2.7},
	{Src: "IR", Dst: "IL", Weight: 2.6},
	{Src: "TR", Dst: "DE", Weight: 2.5},
	{Src: "US", Dst: "CA", Weight: 2.4},
	{Src: "CN", Dst: "AU", Weight: 2.4},
	{Src: "NL", Dst: "US", Weight: 2.3},
	{Src: "GB", Dst: "US", Weight: 2.2},
	{Src: "UA", Dst: "PL", Weight: 2.1},
	{Src: "HK", Dst: "SG", Weight: 2.0},
	{Src: "TW", Dst: "JP", Weight: 2.0},
	{Src: "SG", Dst: "AU", Weight: 1.9},
	{Src: "IN", Dst: "GB", Weight: 1.9},
	{Src: "BR", Dst: "AR", Weight: 1.8},
	{Src: "MX", Dst: "US", Weight: 1.8},
	{Src: "RO", Dst: "FR", Weight: 1.7},
	{Src: "PL", Dst: "DE", Weight: 1.7},
	{Src: "ZA", Dst: "GB", Weight: 1.6},
	{Src: "NG", Dst: "US", Weight: 1.6},
	{Src: "EG", Dst: "SA", Weight: 1.5},
	{Src: "AE", Dst: "GB", Weight: 1.5},
	{Src: "TH", Dst: "SG", Weight: 1.5},
	{Src: "PH", Dst: "US", Weight: 1.4},
	{Src: "IT", Dst: "CH", Weight: 1.4},
	{Src: "ES", Dst: "FR", Weight: 1.4},
	{Src: "SE", Dst: "DE", Weight: 1.3},
	{Src: "CA", Dst: "GB", Weight: 1.3},
	{Src: "KR", Dst: "US", Weight: 1.3},
	{Src: "JP", Dst: "AU", Weight: 1.2},
	{Src: "CL", Dst: "BR", Weight: 1.2},
	{Src: "CO", Dst: "US", Weight: 1.2},
	{Src: "PK", Dst: "AE", Weight: 1.1},
	{Src: "BD", Dst: "IN", Weight: 1.1},
	{Src: "MA", Dst: "ES", Weight: 1.1},
	{Src: "KE", Dst: "ZA", Weight: 1.0},
	{Src: "US", Dst: "US", Weight: 2.2},
	{Src: "CN", Dst: "CN", Weight: 1.5},
	{Src: "GB", Dst: "GB", Weight: 1.0},
}

// FallbackCorridors returns a fresh copy of the weighted global fallback pool.
func FallbackCorridors() []Corridor {
	out := make([]Corridor, len(fallbackCorridors))
	copy(out, fallbackCorridors)
	for i := range out {
		out[i].Fallback = true
		if i%2 == 0 {
			out[i].Kind = KindL3
		} else {
			out[i].Kind = KindL7
		}
	}
	return out
}
