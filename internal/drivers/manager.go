package drivers

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"sync"
	"time"
)

const (
	managerMaxEntries = 64
	// A query may run for up to QUERYDECK_QUERY_TIMEOUT (one hour). Keep an
	// entry well past that, otherwise the hourly sweep can close a driver while
	// its query is still running.
	managerIdleTTL = 2 * time.Hour
)

var (
	errManagerClosed     = errors.New("connection manager is closed")
	errConnectionChanged = errors.New("connection configuration changed while connecting; try again")
)

type cacheEntry struct {
	fingerprint [32]byte
	driver      Driver
	lastUsed    time.Time
	refs        int
	retired     bool
	closed      bool
}

type openCall struct {
	fingerprint [32]byte
	done        chan struct{}
	cancel      context.CancelFunc
	entry       *cacheEntry
	err         error
	invalidated bool
	aborted     bool
}

type openFunc func(context.Context, ConnSpec) (Driver, error)

// Manager caches live drivers per connection. Credentials changes invalidate
// the cached entry through the fingerprint check. Callers hold a lease until
// they release the returned driver, so invalidation and eviction cannot close a
// driver that is still serving a request.
type Manager struct {
	open openFunc

	mu      sync.Mutex
	entries map[string]*cacheEntry
	pending map[string]*openCall
	closed  bool
}

func NewManager() *Manager {
	return newManager(Open)
}

func newManager(open openFunc) *Manager {
	return &Manager{
		open:    open,
		entries: map[string]*cacheEntry{},
		pending: map[string]*openCall{},
	}
}

// Acquire returns a connected driver for the spec and a release function that
// must be called when the request no longer uses the driver. Concurrent calls
// for the same connection share one in-flight connection attempt.
func (m *Manager) Acquire(ctx context.Context, id string, spec ConnSpec) (Driver, func(), error) {
	fingerprint, err := fingerprintSpec(spec)
	if err != nil {
		return nil, nil, err
	}

	for {
		m.mu.Lock()
		if m.closed {
			m.mu.Unlock()
			return nil, nil, errManagerClosed
		}

		if entry, ok := m.entries[id]; ok {
			if entry.fingerprint == fingerprint {
				entry.refs++
				entry.lastUsed = time.Now()
				m.mu.Unlock()
				return entry.driver, m.releaseFunc(entry), nil
			}

			// Configuration changed: retire the stale entry.
			delete(m.entries, id)
			var stale []Driver
			if driver := m.retireLocked(entry); driver != nil {
				stale = append(stale, driver)
			}
			m.mu.Unlock()
			closeDriversAsync(stale)
			continue
		}

		if call, ok := m.pending[id]; ok {
			if call.fingerprint != fingerprint {
				m.mu.Unlock()
				select {
				case <-call.done:
					continue
				case <-ctx.Done():
					return nil, nil, ctx.Err()
				}
			}

			m.mu.Unlock()
			select {
			case <-call.done:
				if call.err != nil {
					if call.aborted && ctx.Err() == nil {
						continue
					}
					return nil, nil, call.err
				}

				m.mu.Lock()
				entry := call.entry
				if entry == nil || entry.retired || m.entries[id] != entry {
					m.mu.Unlock()
					continue
				}
				entry.refs++
				entry.lastUsed = time.Now()
				m.mu.Unlock()
				return entry.driver, m.releaseFunc(entry), nil
			case <-ctx.Done():
				return nil, nil, ctx.Err()
			}
		}

		openCtx, cancel := context.WithCancel(ctx)
		call := &openCall{fingerprint: fingerprint, done: make(chan struct{}), cancel: cancel}
		m.pending[id] = call
		m.mu.Unlock()

		driver, openErr := m.open(openCtx, spec)
		cancel()
		aborted := openErr != nil && ctx.Err() != nil

		var stale []Driver
		var lease func()
		m.mu.Lock()
		if m.pending[id] == call {
			delete(m.pending, id)
		}
		call.err = openErr
		call.aborted = aborted
		switch {
		case m.closed:
			if openErr == nil {
				stale = append(stale, driver)
			}
			call.err = errManagerClosed
		case call.invalidated:
			if openErr == nil {
				stale = append(stale, driver)
			}
			call.err = errConnectionChanged
		case openErr != nil:
			// Return the shared connection error to waiters.
		default:
			for len(m.entries) >= managerMaxEntries {
				evicted := m.evictOldestIdleLocked()
				if evicted == nil {
					break
				}
				stale = append(stale, evicted)
			}
			entry := &cacheEntry{
				fingerprint: fingerprint,
				driver:      driver,
				lastUsed:    time.Now(),
				refs:        1,
			}
			m.entries[id] = entry
			call.entry = entry
			lease = m.releaseFunc(entry)
		}
		callErr := call.err
		m.mu.Unlock()

		close(call.done)
		closeDriversAsync(stale)
		if callErr != nil {
			return nil, nil, callErr
		}
		return driver, lease, nil
	}
}

func (m *Manager) releaseFunc(entry *cacheEntry) func() {
	var once sync.Once
	return func() {
		once.Do(func() {
			m.mu.Lock()
			if entry.refs > 0 {
				entry.refs--
			}

			var stale []Driver
			if entry.refs == 0 && entry.retired && !entry.closed {
				entry.closed = true
				stale = append(stale, entry.driver)
			}
			for len(m.entries) > managerMaxEntries {
				evicted := m.evictOldestIdleLocked()
				if evicted == nil {
					break
				}
				stale = append(stale, evicted)
			}
			m.mu.Unlock()

			closeDriversAsync(stale)
		})
	}
}

// retireLocked removes an entry from active use. A driver with active leases
// is closed when its last lease is released.
func (m *Manager) retireLocked(entry *cacheEntry) Driver {
	entry.retired = true
	if entry.refs == 0 && !entry.closed {
		entry.closed = true
		return entry.driver
	}
	return nil
}

func (m *Manager) evictOldestIdleLocked() Driver {
	var (
		victimID string
		victim   *cacheEntry
	)
	for id, entry := range m.entries {
		if entry.refs > 0 || entry.retired {
			continue
		}
		if victim == nil || entry.lastUsed.Before(victim.lastUsed) {
			victimID = id
			victim = entry
		}
	}
	if victim == nil {
		return nil
	}

	delete(m.entries, victimID)
	return m.retireLocked(victim)
}

// Invalidate retires and removes a cached driver, for example after an update
// or deletion. A driver that is still leased closes when the last request
// releases it; an in-flight connection attempt is closed when it completes.
func (m *Manager) Invalidate(id string) {
	m.mu.Lock()
	var stale []Driver
	var cancels []context.CancelFunc
	if entry, ok := m.entries[id]; ok {
		delete(m.entries, id)
		if driver := m.retireLocked(entry); driver != nil {
			stale = append(stale, driver)
		}
	}
	if call, ok := m.pending[id]; ok {
		call.invalidated = true
		delete(m.pending, id)
		if call.cancel != nil {
			cancels = append(cancels, call.cancel)
		}
	}
	m.mu.Unlock()

	for _, cancel := range cancels {
		cancel()
	}
	closeDriversAsync(stale)
}

// Sweep closes connections that have been idle beyond the TTL. The janitor
// calls it periodically; it is also safe to call manually in tests.
func (m *Manager) Sweep() {
	cutoff := time.Now().Add(-managerIdleTTL)

	m.mu.Lock()
	var stale []Driver
	for id, entry := range m.entries {
		if entry.refs > 0 || entry.retired || !entry.lastUsed.Before(cutoff) {
			continue
		}
		delete(m.entries, id)
		if driver := m.retireLocked(entry); driver != nil {
			stale = append(stale, driver)
		}
	}
	m.mu.Unlock()

	closeDriversAsync(stale)
}

func (m *Manager) Close() {
	m.mu.Lock()
	m.closed = true
	var stale []Driver
	var cancels []context.CancelFunc
	for id, entry := range m.entries {
		delete(m.entries, id)
		if driver := m.retireLocked(entry); driver != nil {
			stale = append(stale, driver)
		}
	}
	for id, call := range m.pending {
		call.invalidated = true
		delete(m.pending, id)
		if call.cancel != nil {
			cancels = append(cancels, call.cancel)
		}
	}
	m.mu.Unlock()

	for _, cancel := range cancels {
		cancel()
	}
	for _, driver := range stale {
		_ = driver.Close()
	}
}

func closeDriversAsync(drivers []Driver) {
	for _, driver := range drivers {
		if driver == nil {
			continue
		}
		go func(d Driver) { _ = d.Close() }(driver)
	}
}

func fingerprintSpec(spec ConnSpec) ([32]byte, error) {
	raw, err := json.Marshal(spec)
	if err != nil {
		return [32]byte{}, err
	}

	return sha256.Sum256(raw), nil
}

func base64Encode(raw []byte) string {
	return base64.RawURLEncoding.EncodeToString(raw)
}

func base64Decode(value string) ([]byte, error) {
	return base64.RawURLEncoding.DecodeString(value)
}
