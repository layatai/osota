# Native Wayland preview

This opt-in preview runs allowlisted apps in a private headless Wayland compositor. It does not connect to the running Hyprland display. The gateway can connect to the Wayland agent alongside the X11 agent using the [same desktop-agent protocol](remote-windows.md). Each agent keeps its own connection and input lease. Both appear in the same Apps drawer, and a Wayland failure does not drop X11 windows.

## Build the compositor

Use Python, Pillow, Cython, setuptools, wlroots **0.20**, Wayland development tools, `wayland-protocols`, libdrm, and Pixman. Check that `pkg-config --exists wlroots-0.20 wayland-server pixman-1` succeeds. The Arch Xpra 6.4.4 package on MacPro did not contain a working Wayland server module. This preview uses an external, source-built Xpra revision:

```sh
osota_repo="$PWD"   # Osota checkout
xpra_dir=/absolute/path/to/xpra-checkout
git clone https://github.com/Xpra-org/xpra.git "$xpra_dir"
cd "$xpra_dir"
git checkout 000a578908a54ff52c5d566689f5279ab73319d0
patch -p1 < "$osota_repo/scripts/experiments/xpra-wayland-parent.patch"
patch -p1 < "$osota_repo/scripts/experiments/xpra-wayland-close.patch"
python3 setup.py --minimal build_ext --inplace -j3
```

The patches fix transient ownership and expose Wayland's cooperative toplevel close request. Close asks the app to exit; the app can prompt to save or cancel. Xpra is GPL-licensed and is not bundled in Osota. Review packaging and redistribution before shipping this backend.

## Run an isolated session

Create a private directory for the socket and these allowlisted apps. Adjust the executable paths to match the host:

```sh
umask 077
preview=$(mktemp -d)
mkdir "$preview/workspace"
```

Save as `$preview/apps.json`:

```json
[
  {"id":"foot","label":"Wayland Foot","exec":["/usr/bin/foot","--config=/dev/null","--title=Wayland Foot","--","/usr/bin/bash","--noprofile","--norc"]},
  {"id":"editor","label":"Wayland Mousepad","exec":["/usr/bin/mousepad","--disable-server"]}
]
```

```sh
PYTHONPATH="$xpra_dir${PYTHONPATH:+:$PYTHONPATH}" \
  python3 "$osota_repo/scripts/experiments/xpra-wayland-agent.py" \
  --socket "$preview/agent.sock" --apps "$preview/apps.json" --workspace "$preview/workspace"
```

Start the [loopback Osota preview](../README.md#preview-on-your-mac) with `-wayland-desktop-socket "$preview/agent.sock"` added to its server command. If Chrome and the gateway are on a different machine from the experiment, forward the private socket over SSH (`ssh -N -L /absolute/local/agent.sock:/absolute/remote/agent.sock host`) and point the local gateway at that socket. Open **Apps** in the Dock and search for either configured app. The preview uses a scratch home directory, does not inherit the host desktop socket or D-Bus, and stops the test apps on exit. The native processes still run with the OS account's permissions; the preview is not an app sandbox.

## Enable it on an existing desktop

Run the agent under its own service with a private socket directory and keep its app allowlist separate from X11's. Add a user-systemd drop-in for `osota.service`, substituting the actual Wayland agent socket:

```ini
[Service]
Environment=OSOTA_WAYLAND_DESKTOP_SOCKET=%t/osota-wayland-preview/agent.sock
```

Restart only `osota.service`, then reload and open **Apps**. Look for entries marked **Wayland preview** alongside the X11 apps. Do not attach a second gateway to the same Wayland agent. To turn the preview off, remove this drop-in and restart only the gateway. Save and close native Wayland apps before restarting their agent.

## What was verified

Chrome over the existing WebTransport gateway displayed native Foot and Mousepad windows from a private MacPro Wayland session. Mousepad's **File → New Window** worked through the streamed popup. Keyboard input edited a draft; the save confirmation blocked only its parent and could be cancelled. A browser reload reattached to both apps and retained the unsaved draft. In an isolated joint test, the Apps drawer launched X11 and Wayland apps side by side. The title-bar Close asked Mousepad to save and exited Foot. Restarting the Wayland agent left the X11 window connected and responsive.

Limitations: this prototype treats all owned toplevels as modal because the pinned Xpra API has no `xdg-dialog` modal hint. Popups are clipped to their owner. Fractional scaling, IME, clipboard, arbitrary subsurfaces, and sharing existing Hyprland windows are not part of the preview. Without the close patch, the title-bar button only dismisses the Osota view; quit from the native app to exit. The X11 service and physical Hyprland session are unchanged.

Run the portable regression checks with:

```sh
python3 -B -m unittest discover -s scripts/experiments
```
