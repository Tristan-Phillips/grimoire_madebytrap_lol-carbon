package server

import (
	"encoding/json"
	"net/http"
	"sync"
	"time"
)

// SignalMessage is an SDP offer/answer or ICE candidate exchanged during WebRTC handshake.
type SignalMessage struct {
	Type    string `json:"type"`    // "offer" | "answer" | "candidate"
	Payload string `json:"payload"` // JSON-encoded SDP or ICE candidate
}

type signalQueue struct {
	mu   sync.Mutex
	msgs []SignalMessage
	wake chan struct{}
}

func newSignalQueue() *signalQueue {
	return &signalQueue{wake: make(chan struct{}, 1)}
}

func (q *signalQueue) push(m SignalMessage) {
	q.mu.Lock()
	q.msgs = append(q.msgs, m)
	q.mu.Unlock()
	select {
	case q.wake <- struct{}{}:
	default:
	}
}

func (q *signalQueue) drain() []SignalMessage {
	q.mu.Lock()
	defer q.mu.Unlock()
	out := q.msgs
	q.msgs = nil
	return out
}

type sessionSignal struct {
	toDM    *signalQueue // table → DM
	toTable *signalQueue // DM → table
}

// Hub manages per-session signalling queues.
type Hub struct {
	mu      sync.Mutex
	signals map[string]*sessionSignal
}

func NewHub() *Hub {
	return &Hub{signals: make(map[string]*sessionSignal)}
}

func (h *Hub) getOrCreate(sessionID string) *sessionSignal {
	h.mu.Lock()
	defer h.mu.Unlock()
	if s, ok := h.signals[sessionID]; ok {
		return s
	}
	s := &sessionSignal{
		toDM:    newSignalQueue(),
		toTable: newSignalQueue(),
	}
	h.signals[sessionID] = s
	return s
}

func (h *Hub) remove(sessionID string) {
	h.mu.Lock()
	delete(h.signals, sessionID)
	h.mu.Unlock()
}

// ServeSSE streams pending signal messages to the caller until the request context is done.
func (h *Hub) ServeSSE(w http.ResponseWriter, r *http.Request, q *signalQueue) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", 500)
		return
	}

	// Flush headers + an initial comment immediately so Cloudflare/proxies don't drop the connection.
	w.Write([]byte(": connected\n\n"))
	flusher.Flush()

	// Send a heartbeat comment every 15s to keep the connection alive through proxies.
	tick := time.NewTicker(15 * time.Second)
	defer tick.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-tick.C:
			w.Write([]byte(": heartbeat\n\n"))
			flusher.Flush()
		case <-q.wake:
			for _, msg := range q.drain() {
				b, _ := json.Marshal(msg)
				w.Write([]byte("data: "))
				w.Write(b)
				w.Write([]byte("\n\n"))
			}
			flusher.Flush()
		}
	}
}
