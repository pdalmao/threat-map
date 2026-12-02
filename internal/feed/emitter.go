package feed

import (
	"context"
	"math/rand/v2"
	"time"
)

// Event represents a minimal anonymised threat arc payload containing only country codes
// and optional attack layer kind ("l3" or "l7").
type Event struct {
	S string `json:"s"`
	D string `json:"d"`
	K string `json:"k,omitempty"`
}

// CorridorSource supplies weighted origin-to-destination country pairs.
type CorridorSource interface {
	Corridors() []Corridor
}

// Emitter schedules weighted corridor events at a lively configurable cadence
// and supports immediate injection of live webhook events.
type Emitter struct {
	source  CorridorSource
	minRate float64
	maxRate float64
	emit    func(Event)
}

// NewEmitter constructs an Emitter driving emit at minRate..maxRate events per second.
func NewEmitter(source CorridorSource, minRate, maxRate float64, emit func(Event)) *Emitter {
	if minRate <= 0 {
		minRate = 3.0
	}
	if maxRate < minRate {
		maxRate = minRate
	}
	return &Emitter{
		source:  source,
		minRate: minRate,
		maxRate: maxRate,
		emit:    emit,
	}
}

// Start runs the emission loop until ctx is cancelled.
func (e *Emitter) Start(ctx context.Context) {
	for {
		delay := e.nextDelay()
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
			corridors := e.source.Corridors()
			if c, ok := pickWeighted(corridors); ok {
				kind := c.Kind
				if c.Fallback {
					if rand.IntN(2) == 0 {
						kind = KindL3
					} else {
						kind = KindL7
					}
				}
				e.emit(Event{S: c.Src, D: c.Dst, K: kind})
			}
		}
	}
}

// Inject forwards an externally ingested country pair immediately into the live stream.
func (e *Emitter) Inject(src, dst string) {
	e.emit(Event{S: src, D: dst, K: KindL3})
}

func (e *Emitter) nextDelay() time.Duration {
	rate := e.minRate
	if e.maxRate > e.minRate {
		rate += rand.Float64() * (e.maxRate - e.minRate)
	}
	// Slight +/-20% jitter so bursts feel organic rather than metronomic.
	jitter := 0.8 + rand.Float64()*0.4
	secs := (1.0 / rate) * jitter
	d := time.Duration(secs * float64(time.Second))
	if d < 20*time.Millisecond {
		d = 20 * time.Millisecond
	}
	return d
}

func pickWeighted(corridors []Corridor) (Corridor, bool) {
	if len(corridors) == 0 {
		return Corridor{}, false
	}
	var total float64
	for _, c := range corridors {
		if c.Weight > 0 {
			total += c.Weight
		}
	}
	if total <= 0 {
		return corridors[rand.IntN(len(corridors))], true
	}

	target := rand.Float64() * total
	var acc float64
	for _, c := range corridors {
		if c.Weight <= 0 {
			continue
		}
		acc += c.Weight
		if target <= acc {
			return c, true
		}
	}
	return corridors[len(corridors)-1], true
}
