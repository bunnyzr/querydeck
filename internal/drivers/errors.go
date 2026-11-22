package drivers

import (
	"context"
	"errors"
)

// describeContextError turns cancellation into a message that is useful in the
// query history and can be shown if the response still reaches the browser.
func describeContextError(ctx context.Context, err error) string {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return "Query timed out."
	}

	if errors.Is(ctx.Err(), context.Canceled) {
		return "Query canceled."
	}

	return err.Error()
}
