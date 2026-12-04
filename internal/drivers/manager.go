package drivers

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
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

type cacheEntry struct {
	fingerprint [32]byte
	driver      Driver
	lastUsed    time.Time
}

// Manager caches live drivers per connection. Credentials changes invalidate
// the cached entry through the fingerprint check.
type Manager struct {
	mu      sync.Mutex
	entries map[string]*cacheEntry
}

func NewManager() *Manager {
	return &Manager{entries: map[string]*cacheEntry{}}
}

// Get returns a connected driver for the spec, reusing a cached one when the
// configuration has not changed.
func (m *Manager) Get(ctx context.Context, id string, spec ConnSpec) (Driver, error) {
	fingerprint, err := fingerprintSpec(spec)
	if err != nil {
		return nil, err
	}

	m.mu.Lock()
	if entry, ok := m.entries[id]; ok {
		if entry.fingerprint == fingerprint {
			entry.lastUsed = time.Now()
			driver := entry.driver
			m.mu.Unlock()
			return driver, nil
		}
		// Configuration changed: drop the stale entry.
		delete(m.entries, id)
		go func() { _ = entry.driver.Close() }()
	}
	m.mu.Unlock()

	driver, err := Open(ctx, spec)
	if err != nil {
		return nil, err
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	if existing, ok := m.entries[id]; ok && existing.fingerprint == fingerprint {
		go func() { _ = driver.Close() }()
		existing.lastUsed = time.Now()
		return existing.driver, nil
	}

	// Evict the least recently used entry when the cache is full.
	if len(m.entries) >= managerMaxEntries {
		var oldestID string
		var oldest time.Time
		for key, entry := range m.entries {
			if oldestID == "" || entry.lastUsed.Before(oldest) {
				oldestID = key
				oldest = entry.lastUsed
			}
		}
		if oldestID != "" {
			stale := m.entries[oldestID].driver
			delete(m.entries, oldestID)
			go func() { _ = stale.Close() }()
		}
	}

	m.entries[id] = &cacheEntry{fingerprint: fingerprint, driver: driver, lastUsed: time.Now()}
	return driver, nil
}

// Invalidate closes and removes a cached driver, for example after an update
// or deletion.
func (m *Manager) Invalidate(id string) {
	m.mu.Lock()
	entry, ok := m.entries[id]
	if ok {
		delete(m.entries, id)
	}
	m.mu.Unlock()

	if ok {
		go func() { _ = entry.driver.Close() }()
	}
}

// Sweep closes connections that have been idle beyond the TTL. The janitor
// calls it periodically; it is also safe to call manually in tests.
func (m *Manager) Sweep() {
	cutoff := time.Now().Add(-managerIdleTTL)

	m.mu.Lock()
	var stale []Driver
	for id, entry := range m.entries {
		if entry.lastUsed.Before(cutoff) {
			stale = append(stale, entry.driver)
			delete(m.entries, id)
		}
	}
	m.mu.Unlock()

	for _, driver := range stale {
		// Close waits for in-flight queries; keep it off the janitor's path.
		go func() { _ = driver.Close() }()
	}
}

func (m *Manager) Close() {
	m.mu.Lock()
	entries := m.entries
	m.entries = map[string]*cacheEntry{}
	m.mu.Unlock()

	for _, entry := range entries {
		_ = entry.driver.Close()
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
