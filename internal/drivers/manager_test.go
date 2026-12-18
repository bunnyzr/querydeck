package drivers

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type fakeDriver struct {
	closeOnce sync.Once
	closed    chan struct{}
}

func newFakeDriver() *fakeDriver {
	return &fakeDriver{closed: make(chan struct{})}
}

func (d *fakeDriver) Type() SourceType { return SourceMySQL }
func (d *fakeDriver) Test(context.Context) error {
	return nil
}
func (d *fakeDriver) Execute(context.Context, ExecuteRequest) (*ExecuteResponse, error) {
	return &ExecuteResponse{}, nil
}
func (d *fakeDriver) Schema(context.Context, []string) ([]SchemaNode, error) {
	return nil, nil
}
func (d *fakeDriver) Close() error {
	d.closeOnce.Do(func() { close(d.closed) })
	return nil
}
func (d *fakeDriver) isClosed() bool {
	select {
	case <-d.closed:
		return true
	default:
		return false
	}
}

func waitDriverClosed(t *testing.T, driver *fakeDriver) {
	t.Helper()
	select {
	case <-driver.closed:
	case <-time.After(2 * time.Second):
		t.Fatal("driver was not closed")
	}
}

func managerSpec(host string) ConnSpec {
	return ConnSpec{
		Type:        SourceMySQL,
		Host:        host,
		Port:        3306,
		Credentials: Credentials{Password: "secret"},
	}
}

func TestManagerAcquireSharesConcurrentOpen(t *testing.T) {
	started := make(chan struct{})
	releaseOpen := make(chan struct{})
	var opens atomic.Int32

	manager := newManager(func(context.Context, ConnSpec) (Driver, error) {
		if opens.Add(1) == 1 {
			close(started)
		}
		<-releaseOpen
		return newFakeDriver(), nil
	})
	defer manager.Close()

	const callers = 8
	drivers := make([]Driver, callers)
	releases := make([]func(), callers)
	errs := make([]error, callers)
	var wg sync.WaitGroup

	for index := range callers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			drivers[index], releases[index], errs[index] = manager.Acquire(context.Background(), "conn", managerSpec("db"))
		}()
	}

	<-started
	time.Sleep(20 * time.Millisecond)
	close(releaseOpen)
	wg.Wait()

	if got := opens.Load(); got != 1 {
		t.Fatalf("expected one shared open, got %d", got)
	}
	for index := range callers {
		if errs[index] != nil {
			t.Fatalf("caller %d failed: %v", index, errs[index])
		}
		if drivers[index] != drivers[0] {
			t.Fatalf("caller %d received a different driver", index)
		}
	}
	for _, release := range releases {
		release()
	}

	first := drivers[0].(*fakeDriver)
	manager.Invalidate("conn")
	waitDriverClosed(t, first)
}

func TestManagerInvalidateWaitsForLeaseRelease(t *testing.T) {
	var created []*fakeDriver
	manager := newManager(func(context.Context, ConnSpec) (Driver, error) {
		driver := newFakeDriver()
		created = append(created, driver)
		return driver, nil
	})
	defer manager.Close()

	first, releaseFirst, err := manager.Acquire(context.Background(), "conn", managerSpec("db"))
	if err != nil {
		t.Fatal(err)
	}
	manager.Invalidate("conn")
	time.Sleep(20 * time.Millisecond)
	if first.(*fakeDriver).isClosed() {
		t.Fatal("leased driver was closed before release")
	}

	second, releaseSecond, err := manager.Acquire(context.Background(), "conn", managerSpec("db"))
	if err != nil {
		t.Fatal(err)
	}
	if second == first {
		t.Fatal("invalidated driver was reused")
	}

	releaseFirst()
	waitDriverClosed(t, first.(*fakeDriver))
	time.Sleep(20 * time.Millisecond)
	if second.(*fakeDriver).isClosed() {
		t.Fatal("new driver was closed with the old lease")
	}

	releaseSecond()
	manager.Invalidate("conn")
	waitDriverClosed(t, second.(*fakeDriver))
}

func TestManagerInvalidateDuringOpenDoesNotCache(t *testing.T) {
	started := make(chan struct{})
	releaseOpen := make(chan struct{})
	opened := make(chan *fakeDriver, 1)

	manager := newManager(func(context.Context, ConnSpec) (Driver, error) {
		driver := newFakeDriver()
		opened <- driver
		close(started)
		<-releaseOpen
		return driver, nil
	})
	defer manager.Close()

	var (
		wg         sync.WaitGroup
		driver     Driver
		release    func()
		acquireErr error
	)
	wg.Add(1)
	go func() {
		defer wg.Done()
		driver, release, acquireErr = manager.Acquire(context.Background(), "conn", managerSpec("db"))
	}()

	<-started
	manager.Invalidate("conn")
	close(releaseOpen)
	wg.Wait()

	if !errors.Is(acquireErr, errConnectionChanged) {
		t.Fatalf("expected connection changed error, got %v", acquireErr)
	}
	if driver != nil || release != nil {
		t.Fatal("invalidated open returned a usable driver")
	}
	waitDriverClosed(t, <-opened)
}

func TestManagerInvalidateCancelsPendingOpen(t *testing.T) {
	started := make(chan struct{})
	manager := newManager(func(ctx context.Context, _ ConnSpec) (Driver, error) {
		close(started)
		<-ctx.Done()
		return nil, ctx.Err()
	})
	defer manager.Close()

	done := make(chan error, 1)
	go func() {
		_, _, err := manager.Acquire(context.Background(), "conn", managerSpec("db"))
		done <- err
	}()

	<-started
	manager.Invalidate("conn")
	select {
	case err := <-done:
		if !errors.Is(err, errConnectionChanged) {
			t.Fatalf("expected connection changed error, got %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("pending open was not canceled")
	}
}

func TestManagerAcquireReplacesChangedSpec(t *testing.T) {
	var created []*fakeDriver
	manager := newManager(func(context.Context, ConnSpec) (Driver, error) {
		driver := newFakeDriver()
		created = append(created, driver)
		return driver, nil
	})
	defer manager.Close()

	first, releaseFirst, err := manager.Acquire(context.Background(), "conn", managerSpec("old"))
	if err != nil {
		t.Fatal(err)
	}
	second, releaseSecond, err := manager.Acquire(context.Background(), "conn", managerSpec("new"))
	if err != nil {
		t.Fatal(err)
	}
	if second == first {
		t.Fatal("changed spec reused the old driver")
	}
	if first.(*fakeDriver).isClosed() {
		t.Fatal("old leased driver closed before release")
	}

	releaseFirst()
	waitDriverClosed(t, first.(*fakeDriver))
	if second.(*fakeDriver).isClosed() {
		t.Fatal("new driver closed early")
	}
	releaseSecond()
	manager.Invalidate("conn")
	waitDriverClosed(t, second.(*fakeDriver))
}

func TestManagerEvictsOnlyIdleEntries(t *testing.T) {
	manager := newManager(func(context.Context, ConnSpec) (Driver, error) {
		return newFakeDriver(), nil
	})
	defer manager.Close()

	active, releaseActive, err := manager.Acquire(context.Background(), "active", managerSpec("db"))
	if err != nil {
		t.Fatal(err)
	}
	idle := make([]*fakeDriver, 0, managerMaxEntries-1)
	for index := 1; index < managerMaxEntries; index++ {
		driver, release, err := manager.Acquire(context.Background(), fmt.Sprintf("idle-%d", index), managerSpec("db"))
		if err != nil {
			t.Fatal(err)
		}
		idle = append(idle, driver.(*fakeDriver))
		release()
	}

	extra, releaseExtra, err := manager.Acquire(context.Background(), "extra", managerSpec("db"))
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(20 * time.Millisecond)

	if active.(*fakeDriver).isClosed() {
		t.Fatal("active entry was evicted")
	}
	if extra.(*fakeDriver).isClosed() {
		t.Fatal("new entry was closed")
	}
	closedIdle := 0
	for _, driver := range idle {
		if driver.isClosed() {
			closedIdle++
		}
	}
	if closedIdle != 1 {
		t.Fatalf("expected one idle entry evicted, got %d", closedIdle)
	}

	releaseExtra()
	releaseActive()
	manager.Invalidate("active")
	manager.Invalidate("extra")
}

func TestManagerTrimsOverCapacityAfterRelease(t *testing.T) {
	manager := newManager(func(context.Context, ConnSpec) (Driver, error) {
		return newFakeDriver(), nil
	})
	defer manager.Close()

	drivers := make([]*fakeDriver, 0, managerMaxEntries+1)
	releases := make([]func(), 0, managerMaxEntries+1)
	for index := 0; index <= managerMaxEntries; index++ {
		driver, release, err := manager.Acquire(context.Background(), fmt.Sprintf("conn-%d", index), managerSpec("db"))
		if err != nil {
			t.Fatal(err)
		}
		drivers = append(drivers, driver.(*fakeDriver))
		releases = append(releases, release)
	}
	if len(drivers) != managerMaxEntries+1 {
		t.Fatalf("unexpected driver count: %d", len(drivers))
	}
	for index, driver := range drivers {
		if driver.isClosed() {
			t.Fatalf("driver %d closed while leased", index)
		}
	}

	// Releasing one lease brings the cache over capacity; the released entry is
	// the oldest idle one and is evicted.
	releases[0]()
	waitDriverClosed(t, drivers[0])
	for index, release := range releases {
		if index > 0 {
			release()
		}
	}
}

func TestManagerSweepSkipsLeasedEntries(t *testing.T) {
	manager := newManager(func(context.Context, ConnSpec) (Driver, error) {
		return newFakeDriver(), nil
	})
	defer manager.Close()

	active, releaseActive, err := manager.Acquire(context.Background(), "active", managerSpec("db"))
	if err != nil {
		t.Fatal(err)
	}
	old, releaseOld, err := manager.Acquire(context.Background(), "old", managerSpec("db"))
	if err != nil {
		t.Fatal(err)
	}
	releaseOld()

	manager.mu.Lock()
	for _, entry := range manager.entries {
		entry.lastUsed = time.Now().Add(-managerIdleTTL - time.Minute)
	}
	manager.mu.Unlock()

	manager.Sweep()
	waitDriverClosed(t, old.(*fakeDriver))
	time.Sleep(20 * time.Millisecond)
	if active.(*fakeDriver).isClosed() {
		t.Fatal("sweep closed a leased driver")
	}

	releaseActive()
	manager.Sweep()
	waitDriverClosed(t, active.(*fakeDriver))
}

func TestManagerCloseWaitsForLeaseRelease(t *testing.T) {
	manager := newManager(func(context.Context, ConnSpec) (Driver, error) {
		return newFakeDriver(), nil
	})

	driver, release, err := manager.Acquire(context.Background(), "conn", managerSpec("db"))
	if err != nil {
		t.Fatal(err)
	}
	manager.Close()
	if driver.(*fakeDriver).isClosed() {
		t.Fatal("close closed a leased driver")
	}
	if _, _, err := manager.Acquire(context.Background(), "conn", managerSpec("db")); !errors.Is(err, errManagerClosed) {
		t.Fatalf("expected manager closed error, got %v", err)
	}

	release()
	waitDriverClosed(t, driver.(*fakeDriver))
}

func TestManagerCloseRejectsAcquireAndClosesPendingOpen(t *testing.T) {
	started := make(chan struct{})
	releaseOpen := make(chan struct{})
	opened := make(chan *fakeDriver, 1)

	manager := newManager(func(context.Context, ConnSpec) (Driver, error) {
		driver := newFakeDriver()
		opened <- driver
		close(started)
		<-releaseOpen
		return driver, nil
	})

	var (
		wg         sync.WaitGroup
		driver     Driver
		acquireErr error
	)
	wg.Add(1)
	go func() {
		defer wg.Done()
		driver, _, acquireErr = manager.Acquire(context.Background(), "conn", managerSpec("db"))
	}()

	<-started
	manager.Close()
	close(releaseOpen)
	wg.Wait()

	if !errors.Is(acquireErr, errManagerClosed) {
		t.Fatalf("expected manager closed error, got %v", acquireErr)
	}
	if driver != nil {
		t.Fatal("closed manager returned a driver")
	}
	waitDriverClosed(t, <-opened)

	if _, _, err := manager.Acquire(context.Background(), "conn", managerSpec("db")); !errors.Is(err, errManagerClosed) {
		t.Fatalf("expected manager closed error after close, got %v", err)
	}
}
