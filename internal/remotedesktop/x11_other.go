//go:build !linux

package remotedesktop

import (
	"context"
	"errors"
)

func ServeX11(context.Context, X11Config) error {
	return errors.New("the headless X11 agent requires Linux")
}
