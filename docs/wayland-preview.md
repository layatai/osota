# Native Wayland preview

This is an experiment, not part of the installed Osota services. A private headless Wayland compositor runs allowlisted apps. Its Unix socket speaks the [same desktop-agent protocol](remote-windows.md) as X11, so the existing gateway, Apps drawer, Dock, and window shell need no Wayland-specific code. It does not connect to the running Hyprland display. One gateway points to one graphics agent; run a separate preview gateway to leave X11 running.

## Build the compositor

Use Python, Pillow, Cython, setuptools, wlroots **0.20**, Wayland development tools, `wayland-protocols`, libdrm, and Pixman. Check that `pkg-config --exists wlroots-0.20 wayland-server pixman-1` succeeds. The Arch Xpra 6.4.4 package on MacPro did not contain a working Wayland server module. This preview uses an external, source-built Xpra revision:

```sh
osota_repo="$PWD"   # Osota checkout
xpra_dir=/absolute/path/to/xpra-checkout
git clone https://github.com/Xpra-org/xpra.git "$xpra_dir"
cd "$xpra_dir"
git checkout 000a578908a54ff52c5d566689f5279ab73319d0
patch -p1 < "$osota_repo/scripts/experiments/xpra-wayland-parent.patch"
python3 setup.py --minimal build_ext --inplace -j3
```

The patch restores transient ownership when a window is first mapped and uses the correct wlroots surface lookup. Xpra is GPL-licensed and is not bundled in Osota. Review packaging and redistribution before shipping this backend.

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

Start the [loopback Osota preview](../README.md#preview-on-your-mac) with `-remote-desktop-socket "$preview/agent.sock"` added to its server command. If Chrome and the gateway are on a different machine from the experiment, forward the private socket over SSH (`ssh -N -L /absolute/local/agent.sock:/absolute/remote/agent.sock host`) and point the local gateway at that socket. Open **Apps** in the Dock and search for either configured app. The preview uses a scratch home directory, does not inherit the host desktop socket or D-Bus, and stops the test apps on exit. The native processes still run with the OS account's permissions; the preview is not an app sandbox.

## What was verified

Chrome over the existing WebTransport gateway displayed native Foot and Mousepad windows from a private MacPro Wayland session. Mousepad's **File → New Window** worked through the streamed popup. Keyboard input edited a draft; the save confirmation blocked only its parent and could be cancelled. A browser reload reattached to both apps and retained the unsaved draft.

Limitations: this prototype treats all owned toplevels as modal because the pinned Xpra API has no `xdg-dialog` modal hint. Popups are clipped to their owner. Cooperative native close, fractional scaling, IME, clipboard, arbitrary subsurfaces, and sharing existing Hyprland windows are not part of the preview. Closing an Osota view dismisses it locally; close the app from its own menu to exit. The production X11 service and the physical Hyprland session are unchanged.

Run the portable regression checks with:

```sh
python3 -B -m unittest discover -s scripts/experiments
```
