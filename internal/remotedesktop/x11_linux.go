package remotedesktop

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/jezek/xgb"
	"github.com/jezek/xgb/composite"
	"github.com/jezek/xgb/res"
	x "github.com/jezek/xgb/xproto"
	"github.com/jezek/xgb/xtest"
)

const screenWidth, screenHeight = 2560, 1440

type nativeWindow struct {
	Window
	xid    x.Window
	parent x.Window
}

type x11Desktop struct {
	mu                    sync.Mutex
	ctx                   context.Context
	conn                  *xgb.Conn
	popupTracking         bool
	root                  x.Window
	atoms                 map[string]x.Atom
	generation            string
	attached              context.Context
	windows               map[string]nativeWindow
	focused               string
	keys                  map[string]byte
	heldKeys, heldButtons map[byte]bool
	apps                  []linuxApp
	config                X11Config
	env                   []string
	running               int
}

func ServeX11(ctx context.Context, cfg X11Config) error {
	if os.Geteuid() == 0 {
		return errors.New("run Linux Apps as an unprivileged user")
	}
	if !filepath.IsAbs(cfg.Socket) || !filepath.IsAbs(cfg.AppsFile) || !filepath.IsAbs(cfg.Workspace) {
		return errors.New("Linux Apps needs absolute socket, config and workspace paths")
	}
	apps, err := loadLinuxApps(cfg.AppsFile)
	if err != nil {
		return fmt.Errorf("Linux Apps config: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(cfg.Socket), 0700); err != nil {
		return err
	}
	runtimeDir, err := os.MkdirTemp(filepath.Dir(cfg.Socket), ".osota-x11-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(runtimeDir)
	auth := filepath.Join(runtimeDir, "authority")
	if err := os.WriteFile(auth, nil, 0600); err != nil {
		return err
	}
	var secret [16]byte
	if _, err := rand.Read(secret[:]); err != nil {
		return err
	}
	cookie := hex.EncodeToString(secret[:])
	// Xvfb loads the cookie from the authorization file regardless of the display field.
	// The application clients use that field, so add the chosen display after startup.
	authorize := func(display string) error {
		command := exec.CommandContext(ctx, "xauth", "-q", "-f", auth)
		command.Stdin = strings.NewReader("add " + display + " MIT-MAGIC-COOKIE-1 " + cookie + "\n")
		if err := command.Run(); err != nil {
			return fmt.Errorf("xauth: %w", err)
		}
		return nil
	}
	if err := authorize(":0"); err != nil {
		return err
	}
	readFD, writeFD, err := os.Pipe()
	if err != nil {
		return err
	}
	defer readFD.Close()
	defer writeFD.Close()
	lifetime, cancel := context.WithCancel(ctx)
	defer cancel()
	screen := fmt.Sprintf("%dx%dx24", screenWidth, screenHeight)
	server := exec.CommandContext(lifetime, "Xvfb", "-displayfd", "3", "-screen", "0", screen, "-nolisten", "tcp", "-noreset", "-auth", auth)
	server.ExtraFiles = []*os.File{writeFD}
	server.Stdout, server.Stderr = os.Stderr, os.Stderr
	server.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
	if err := server.Start(); err != nil {
		return fmt.Errorf("start Xvfb: %w", err)
	}
	writeFD.Close()
	exited := make(chan struct{})
	go func() { _ = server.Wait(); close(exited); cancel() }()
	defer func() { cancel(); <-exited }()
	if err := readFD.SetReadDeadline(time.Now().Add(5 * time.Second)); err != nil {
		return err
	}
	line, err := bufio.NewReaderSize(readFD, 64).ReadSlice('\n')
	if err != nil {
		return fmt.Errorf("read Xvfb display: %w", err)
	}
	number, err := strconv.ParseUint(strings.TrimSpace(string(line)), 10, 15)
	if err != nil {
		return errors.New("invalid display number from Xvfb")
	}
	display := fmt.Sprintf(":%d", number)
	if err := authorize(display); err != nil {
		return err
	}
	conn, err := connectX11(lifetime, fmt.Sprintf("/tmp/.X11-unix/X%d", number), cookie)
	if err != nil {
		return err
	}
	defer conn.Close()
	if err := composite.Init(conn); err != nil {
		return err
	}
	if _, err := composite.QueryVersion(conn, 0, 4).Reply(); err != nil {
		return err
	}
	if err := xtest.Init(conn); err != nil {
		return err
	}
	setup := x.Setup(conn)
	root := setup.DefaultScreen(conn).Root
	if err := composite.RedirectSubwindowsChecked(conn, root, composite.RedirectAutomatic).Check(); err != nil {
		return err
	}
	atoms := make(map[string]x.Atom)
	for _, name := range []string{"_OSOTA_REMOTE_ID", "_NET_WM_NAME", "_NET_WM_ICON", "_NET_WM_STATE", "_NET_WM_STATE_MODAL", "WM_PROTOCOLS", "WM_DELETE_WINDOW"} {
		atom, err := x.InternAtom(conn, false, uint16(len(name)), name).Reply()
		if err != nil {
			return err
		}
		atoms[name] = atom.Atom
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	profiles := filepath.Join(filepath.Dir(cfg.AppsFile), "linux-apps-profile")
	if err := os.MkdirAll(profiles, 0700); err != nil {
		return err
	}
	d := &x11Desktop{ctx: lifetime, conn: conn, popupTracking: res.Init(conn) == nil, root: root, generation: rand.Text(), atoms: atoms,
		apps: apps, config: cfg, keys: x11Keys(conn, setup), heldKeys: map[byte]bool{}, heldButtons: map[byte]bool{},
		env: []string{"HOME=" + home, "PATH=" + os.Getenv("PATH"), "LANG=" + os.Getenv("LANG"), "DISPLAY=" + display, "XAUTHORITY=" + auth,
			"XDG_RUNTIME_DIR=" + runtimeDir, "XDG_CONFIG_HOME=" + profiles, "XDG_SESSION_TYPE=x11", "GDK_BACKEND=x11", "QT_QPA_PLATFORM=xcb"}}
	slog.Info("Linux Apps ready", "display", display, "apps", len(apps))
	if err := ServeLocal(lifetime, cfg.Socket, d); err != nil {
		return err
	}
	if ctx.Err() == nil {
		return errors.New("Xvfb stopped")
	}
	return nil
}

func connectX11(ctx context.Context, socket, cookie string) (*xgb.Conn, error) {
	timeout, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	for {
		conn, err := (&net.Dialer{}).DialContext(timeout, "unix", socket)
		if err == nil {
			_ = conn.SetDeadline(time.Now().Add(time.Second))
			xconn, err := xgb.NewConnNetWithCookieHex(conn, cookie)
			if err == nil {
				_ = conn.SetDeadline(time.Time{})
				return xconn, nil
			}
			conn.Close()
		}
		select {
		case <-timeout.Done():
			return nil, errors.New("could not connect to the private Xvfb display")
		case <-time.After(40 * time.Millisecond):
		}
	}
}

func (d *x11Desktop) property(id x.Window, atom x.Atom) []byte {
	p, err := x.GetProperty(d.conn, false, id, atom, x.AtomAny, 0, 128).Reply()
	if err != nil || p == nil {
		return nil
	}
	return p.Value
}

func (d *x11Desktop) protocolClose(id x.Window) bool {
	return containsAtom(d.property(id, d.atoms["WM_PROTOCOLS"]), d.atoms["WM_DELETE_WINDOW"])
}

func containsAtom(atoms []byte, atom x.Atom) bool {
	for len(atoms) >= 4 {
		if x.Atom(xgb.Get32(atoms)) == atom {
			return true
		}
		atoms = atoms[4:]
	}
	return false
}

func (d *x11Desktop) scan() (map[string]nativeWindow, []string, error) {
	tree, err := x.QueryTree(d.conn, d.root).Reply()
	if err != nil {
		return nil, nil, ErrUnavailable
	}
	windows := make(map[string]nativeWindow)
	ids := make(map[x.Window]string)
	order := []string{}
	// Override-redirect menus and tooltips are composited with their owner, not admitted as top-level windows.
	for _, xid := range tree.Children {
		if len(order) == maxWatches {
			break
		}
		attrs, err := x.GetWindowAttributes(d.conn, xid).Reply()
		if err != nil || attrs.MapState != x.MapStateViewable || attrs.OverrideRedirect || attrs.Class != x.WindowClassInputOutput {
			continue
		}
		title := d.property(xid, d.atoms["_NET_WM_NAME"])
		if len(title) == 0 {
			title = d.property(xid, x.AtomWmName)
		}
		class := d.property(xid, x.AtomWmClass)
		if len(title) == 0 && len(class) == 0 {
			continue
		}
		label := strings.TrimSpace(strings.ToValidUTF8(string(title), "�"))
		if label == "" {
			label = "Linux window"
		}
		geometry, err := x.GetGeometry(d.conn, x.Drawable(xid)).Reply()
		if err != nil || (geometry.Depth != 24 && geometry.Depth != 32) {
			continue
		}
		id := string(d.property(xid, d.atoms["_OSOTA_REMOTE_ID"]))
		if len(id) != len(d.generation) {
			id = rand.Text()
			if err := x.ChangePropertyChecked(d.conn, x.PropModeReplace, xid, d.atoms["_OSOTA_REMOTE_ID"], x.AtomString, 8, uint32(len(id)), []byte(id)).Check(); err != nil {
				continue
			}
		}
		parent := x.Window(0)
		if value := d.property(xid, x.AtomWmTransientFor); len(value) >= 4 {
			parent = x.Window(xgb.Get32(value))
		}
		content := Content{Width: uint32(geometry.Width), Height: uint32(geometry.Height), Revision: 1}
		var icon string
		if old, ok := d.windows[id]; ok {
			icon = old.IconPNG
			content.Revision = old.Content.Revision
			if old.Content.Width != content.Width || old.Content.Height != content.Height {
				content.Revision++
			}
		} else {
			icon = d.windowIcon(xid, class)
		}
		state := "ready"
		if content.Width > screenWidth || content.Height > screenHeight || content.Width == 0 || content.Height == 0 {
			state = "unavailable"
		}
		modal := parent != 0 && containsAtom(d.property(xid, d.atoms["_NET_WM_STATE"]), d.atoms["_NET_WM_STATE_MODAL"])
		windows[id] = nativeWindow{Window: Window{ID: id, Title: label, IconPNG: icon, Content: content, State: state, Modal: modal,
			Can: Capabilities{Input: state == "ready", Resize: true, RequestClose: d.protocolClose(xid)}}, xid: xid, parent: parent}
		ids[xid], order = id, append(order, id)
	}
	for id, win := range windows {
		win.ParentID = ids[win.parent]
		windows[id] = win
	}
	return windows, order, nil
}

func (d *x11Desktop) Attach(ctx context.Context) (Snapshot, <-chan Event, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	next, order, err := d.scan()
	if err != nil {
		return Snapshot{}, nil, err
	}
	d.attached, d.windows = ctx, next
	s := Snapshot{ID: "linux-apps", Generation: d.generation, Mode: "managed", Apps: []App{}, Windows: []Window{}, ResizeLimit: &Size{screenWidth, screenHeight}}
	for _, app := range d.apps {
		s.Apps = append(s.Apps, app.App)
	}
	for _, id := range order {
		s.Windows = append(s.Windows, next[id].Window)
	}
	events := make(chan Event)
	go d.changes(ctx, events)
	return s, events, nil
}

func (d *x11Desktop) changes(ctx context.Context, events chan<- Event) {
	defer close(events)
	ticker := time.NewTicker(150 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		d.mu.Lock()
		previous := d.windows
		next, order, err := d.scan()
		if err == nil && d.attached == ctx {
			d.windows = next
			if d.focused != "" && next[d.focused].ID == "" {
				d.release()
			}
		}
		active := d.attached == ctx
		d.mu.Unlock()
		if err != nil || !active {
			return
		}
		send := func(e Event) bool {
			select {
			case events <- e:
				return true
			case <-ctx.Done():
				return false
			}
		}
		for id := range previous {
			if _, ok := next[id]; !ok && !send(Event{Remove: id}) {
				return
			}
		}
		for _, id := range order {
			win := next[id].Window
			if win != previous[id].Window && !send(Event{Upsert: &win}) {
				return
			}
		}
	}
}
