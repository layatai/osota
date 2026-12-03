# Osota

Osota is a browser desktop for one owner. Terminal, Files, and Text Editor share a persistent Linux workspace. Notes and Calculator run in their own windows. The optional **Pi** app connects to a server-side Pi Native runtime for session-only chat and approved tools.

## Install on Linux

Run this from the Linux account that should operate Osota on an x86-64 or ARM64 server with systemd, tmux, Python 3, and a running Tailscale connection. Enable MagicDNS and Tailscale HTTPS certificates first. The account needs permission to obtain its Tailscale certificate.

```sh
curl -fsSL https://raw.githubusercontent.com/layatai/osota/main/install.sh | bash
```

The installer verifies the GitHub release checksum, installs the Go binary and web assets, and starts the desktop and a separate host Terminal service. It prints the private desktop URL when both services are ready. The default port is 8443. Host Terminal opens the account’s login shell in its home directory and uses its installed tools, network, and Linux permissions, including any existing Docker or sudo access.

Use `bash -s -- --check` after the pipe to check prerequisites and download integrity. Pass `--port` to choose another port or `--owner` to select the Tailscale login on a tagged server. Use `--upgrade` to upgrade an existing installation in its current Terminal mode. To migrate an existing container installation, pass `--upgrade --terminal host` after finishing any running Terminal jobs. `--terminal container` selects the Docker mode. Upgrades preserve files and notes under `~/.local/state/osota/data`.

### Install Osota as an app

Open your private Osota HTTPS URL while connected to Tailscale. In desktop Chrome or Edge, use **Install Osota** in the address bar or browser menu. In Safari on macOS, choose **File → Add to Dock**. On iPhone, open Osota in Safari and choose **Share → Add to Home Screen** (enable **Open as Web App** if shown). On Android Chrome, choose **Install app** or **Add to Home screen**.

The installed app opens in its own window. On phones, use the scrollable Dock to switch between apps. Switching keeps open tabs and shells in place. Osota needs the private host online; it doesn’t offer offline access. Files needs HTTP/3, and Terminal and Browser’s **HTML** and **Video** modes also need WebTransport. If a connection drops, Terminal reconnects to the same shell while the workspace service is still running.

### Open existing folders in Files

Add named, absolute directory paths to `~/.local/state/osota/data/app/folders.json` on the Linux server. This example adds the server account’s home as a shortcut in Files.

```json
{
  "Home": "/home/alex"
}
```

Restart the desktop with `systemctl --user restart osota.service`. Files and Text Editor use the original files in each configured folder. Access follows the service account’s Linux permissions. Files protects Osota’s private data, TLS files, and active release files. Host Terminal runs in a separate user service so its shell can survive a desktop-service restart.

Right-click a file or folder in Files for **Rename**, **Copy**, or **Cut**. Navigate to a destination and choose **Paste**, or right-click a folder and choose **Paste Into**. Existing destination items are protected from replacement. Moves require the source and destination to be on the same filesystem. The desktop, window titles, and dock also have right-click menus. Press **Shift+F10** on a focused item to open its menu from the keyboard.

Drag a file or folder onto another folder to move it there. Drop onto **Home** or **Workspace** to move it to that location’s top level, or onto the **Parent folder** button to move it one level up.

### Leave Osota

Choose **Log Out…** from the Osota menu to leave this browser tab. In alternate desktops it’s also available from Start or the status panel. Osota checks for unsaved edits before leaving. Terminal shells and native apps stay running, and your Tailscale identity is unchanged.

### Arrange windows

Use the **Window** menu to tile the focused Osota window into halves, quarters, or thirds, maximize it, or restore its previous size. Press **⌃⌥ + an arrow** for a half, **⌃⌥↩** to maximize, and **⌃⌥⌫** to restore. Drag a title bar to an edge or corner to preview a layout, then release to apply it. Turn off drag snapping in **Settings → Desktop & Dock**. These controls are inspired by [Rectangle](https://github.com/rxhanson/Rectangle) and work only inside Osota.

### Work in tabs

Files, Terminal, and Browser have a **+** button for a new tab. Use Left and Right Arrow with the tab bar focused to switch tabs, or Delete to close a selected tab when more than one is open. Files keeps a separate folder in each tab. Browser keeps each page and its history, with up to two **HTML** or **Video** sessions at once.

Each numbered Terminal tab attaches to a separate workspace shell. Closing a tab detaches it without stopping its commands. Opening that number again reconnects to the same shell while the workspace service is running.

### Add websites to the desktop

Open **Settings → Web Apps**, enter a name and a full website URL, then select **Add Web App**. The shortcut appears in the dock and in **Search Apps** (⌘K). It opens in a new browser tab. Shortcuts are saved in this browser profile and can be removed from the same Settings pane.

### Browse through the Linux server

Open **Browser** from the dock or launcher. Enter a public URL, a server hostname, or an address such as `localhost:3000`, `127.0.0.1:3000`, or `[::1]:3000`. For a bare name with an explicit port other than `443`, Browser starts with HTTP. Include `https://` when that port uses TLS.

Chrome renders the page while Osota relays its same-origin requests through the Linux server's resolver. Each relayed site uses a separate HTTPS origin on the server's address, so the owner must be able to reach the server's ephemeral TCP ports over Tailscale. Absolute links to other origins can leave the relay. **HTML** and **Video** use a sandboxed Chromium session on the server when Chromium is installed. It uses a temporary profile, so it starts without your usual Chrome sign-ins.

The relay stores HTTP cookies on the server, keeps them separate by upstream site, and disables service workers. Use **HTML** or **Video** for apps that depend on JavaScript-managed browser cookies or service workers.

**HTML** starts with a compressed DOM snapshot and streams subsequent page changes over QUIC. The site runs in server Chromium. Choose **Video** for canvas, WebGL, and other content the DOM view cannot reproduce. Switching modes keeps the same Chromium tab.

Video uses VP8 on a separate QUIC stream from keyboard and pointer input. Install FFmpeg with the `libvpx` encoder on the Linux server for video. Chrome decodes VP8 with WebCodecs. Video keeps the viewport resolution up to 1600 × 1000 pixels (rounded to even dimensions). Osota uses image streaming when either side lacks video support.

**Frame**, the default mode, loads the original page in an iframe on a separate relay origin. Osota rewrites absolute same-origin links and assets and intercepts same-origin Fetch, XHR, WebSocket, and EventSource requests. For iframe responses, the relay removes `X-Frame-Options` and sets `frame-ancestors` to the Osota desktop origin. Other upstream policies, such as script restrictions, still apply.

In **Frame** mode, Chrome loads cross-origin resources such as images, stylesheets and APIs directly. The site's Content Security Policy and standard browser CORS rules apply. Same-origin requests use the Osota relay and the server's DNS.

In **Frame**, links to the current site use its relay, including links that ask for a new tab. HTTPS redirects between a domain and its `www` name follow automatically. Other cross-origin redirects offer a Continue button without a second confirmation. Ordinary cross-origin links still ask before opening through the server. Use **HTML** for sites that reject iframe requests. Nested frames are limited to the current site's relay.

**Settings → Network** shows the server's hostname, addresses, nameservers, and DNS search domains. It also shows per-interface DNS where systemd-resolved reports it.

## Linux Apps

Linux Apps is opt-in. It launches allowlisted X11 applications in a private, headless Xvfb session on the Linux host. Each top-level window appears inside Osota with its own controls. A browser reload or desktop-service restart does not stop the native applications; stopping the Linux Apps service does.

1. Install `Xvfb`, `xauth`, and the applications you want to run. On a host without an X server, `/tmp/.X11-unix` must exist as a root-owned directory with mode `1777` (normally created by the X server packages or systemd-tmpfiles).
2. Create `~/.local/state/osota/data/app/linux-apps.json` as the user running Osota. List executable paths and fixed arguments. An optional absolute `icon` path to a PNG (up to 128×128 and 64 KiB) supplies its Apps drawer icon and a fallback for its native window icon. Do not allowlist executables you do not trust: they run with the Osota service account's permissions.

   ```json
   [
     { "id": "xclock", "label": "Clock", "exec": ["/usr/bin/xclock"] },
     { "id": "terminal", "label": "XTerm", "exec": ["/usr/bin/xterm"] }
   ]
   ```

3. Copy [`osota-linux-apps.service`](scripts/user-units/osota-linux-apps.service) to `~/.config/systemd/user/` and run `systemctl --user daemon-reload && systemctl --user enable --now osota-linux-apps.service`.
4. Add this drop-in with `systemctl --user edit osota.service`, then restart `osota.service` and reload the web desktop. Open **Apps** from the Dock (or press ⌘K), then choose an entry marked **Linux apps**.

   ```ini
   [Service]
   Environment=OSOTA_REMOTE_DESKTOP_SOCKET=%t/osota-linux-apps/desktop.sock
   ```

The [remote windows protocol](docs/remote-windows.md) also defines the boundary for future Wayland, Windows, and macOS adapters. Native dropdowns and nested submenus are drawn inside their app window and clipped at its edges. Modal dialogs block their parent window without blocking other apps. Native Wayland apps, desktop sharing, clipboard, audio, and software keyboard or IME input are not supported by this X11 adapter. The [native Wayland preview](docs/wayland-preview.md) can be enabled in the same Apps drawer without replacing X11.

### Show installed Linux apps

An optional `data/app/linux-catalog.json` lists installed apps in **Apps**. Only configured native allowlists can launch native apps. On Omarchy, direct HTTPS website shortcuts open in a browser tab instead of invoking the host launcher. Other entries are marked **Not enabled**. On a Linux host with Python GObject introspection (`python-gobject` on Arch), export apps visible to the host desktop menu:

```sh
catalog="$HOME/.local/state/osota/data/app/linux-catalog.json"
umask 077
tmp=$(mktemp "$catalog.XXXXXXXX")
python3 scripts/export-linux-app-catalog.py > "$tmp" && mv -f "$tmp" "$catalog"
rm -f "$tmp"
```

Run this with the desktop's `XDG_CURRENT_DESKTOP` set (for example, `Hyprland` on Omarchy). Pass the paths to your native allowlist files after `scripts/export-linux-app-catalog.py` to mark their matching entries **Native app offline** when the agent isn't connected. Refresh the snapshot after changing the menu or allowlists, then reload the browser.

### Native apps and temporary storage

If Xvfb or an app fails with `Disk quota exceeded` on a shared `/tmp`, use `PrivateTmp=disconnected` in a drop-in for each graphics agent (requires a systemd version that supports it). For X11, also set `TemporaryFileSystem=/tmp/.X11-unix:mode=0700,uid=1000,gid=1000`, replacing the numbers with the agent user's UID and GID so Xvfb can create its socket. Save and close native apps before restarting the agents. This does not change the gateway or Terminal; the agents' private temporary files are discarded on restart.

## Agents menu

The robot icon in the top-right menu bar can show Omarchy’s cached agent usage: plans, limits, reset times, prepaid balances, and today’s totals. For a user service running as the same account as Omarchy, add this drop-in to `osota.service` and restart only the gateway:

```ini
[Service]
Environment=OSOTA_AGENT_USAGE_DIR=%h/.local/state/omarchy/agents/usage
```

Set the path to Omarchy’s usage directory if `XDG_STATE_HOME` differs. **Reload** rereads the cache. Osota does not run collectors, read credentials or transcripts, or change accounts.

## Tailscale menu

Click the Tailscale dots in the top-right menu bar to see the Osota host's connection state, its current exit node if selected, and the devices visible to it. Search by name or address and expand a device to copy its IPv4, IPv6, hostname, or MagicDNS address. The owner-only menu reads status on demand; connecting, account and exit-node changes, and Taildrop remain in the native Tailscale client.

## Chat with Pi Native

Open **Pi** from the dock, Osota menu, or launcher. It uses the same native Rust runtime as the mobile demos, not a browser-side agent or Node service. The runtime is a separately installed, trusted server component; the public Osota build does not download or bundle its source or binary.

Configure `OSOTA_PI_NATIVE_LIBRARY` (or `-pi-native-library`) with the absolute shared-library path, then restart the desktop service. With a compatible ABI 1 library installed, offline Unicode chat and `/echo hello` work without credentials. **Connection…** accepts transient OpenAI or Codex credentials for that session. Only approved `echo` is enabled—no shell, filesystem, or arbitrary tool registration. New Session and window Close discard the conversation and credentials.

See [Pi Native setup, boundaries, and verification](docs/pi-native.md) for installation, lifecycle limits, and real-core/browser test commands. Without the optional runtime, Pi shows a setup message and the rest of the desktop works normally.

## Build

Use Go 1.27.4 and Bun 1.3.14. Run these commands from the checkout root.

```sh
(cd web && bun install --frozen-lockfile && bun run build)
CGO_ENABLED=0 go build -o bin/osota ./cmd/osota
```

## Local checks

The Go integration test uses Bash and tmux to exercise HTTP/3 and a live Terminal session.

```sh
go test -race ./...
go vet ./...
(cd web && bun run typecheck && bun test)
```

## Preview on your Mac

Create a disposable data directory and a short-lived certificate with OpenSSL. The preview listens on loopback, requires no Tailscale account, and uses its own files.

```sh
osota_preview="$(mktemp -d)"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 2 \
  -subj '/CN=127.0.0.1' -addext 'subjectAltName=IP:127.0.0.1' \
  -keyout "$osota_preview/key.pem" -out "$osota_preview/cert.pem"
printf 'Preview files at %s\n' "$osota_preview"

bin/osota -dev -listen 127.0.0.1:8443 -origin https://127.0.0.1:8443 \
  -cert "$osota_preview/cert.pem" -key "$osota_preview/key.pem" \
  -data "$osota_preview/data" -assets web/dist
```

In another shell, set `osota_preview` to the printed path. Use a fresh Chrome profile and trust only the preview certificate's public key for that Chrome process. [Chromium QUIC development](https://www.chromium.org/quic/playing-with-quic/)

```sh
osota_spki="$(openssl x509 -in "$osota_preview/cert.pem" -pubkey -noout |
  openssl pkey -pubin -outform DER | openssl dgst -sha256 -binary | openssl base64 -A)"
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --user-data-dir="$osota_preview/chrome" \
  --ignore-certificate-errors-spki-list="$osota_spki" \
  https://127.0.0.1:8443
```

For a trusted local Terminal preview, start the relay in a separate shell once the server has created the workspace. This requires Bash and tmux. The shell has your local account's filesystem permissions, so use only trusted commands. The Linux setup below runs Terminal in a container.

```sh
env -i PATH="$PATH" HOME="$osota_preview/data/workspace" \
  bin/osota terminal -socket "$osota_preview/data/run/terminal.sock" \
  -workspace "$osota_preview/data/workspace"
```

### Preview the remote windows protocol

Add `-remote-windows-demo` to the `-dev` server command above and open `https://127.0.0.1:8443/?remote-windows-demo` in Chrome. Close other demo tabs first; the preview supports one attached viewer. Click either **Demo document** and type to update its frame. Press **L** to revoke that window's input permission or **D** to stop sharing the read-only dialog. Reload to reattach without resetting the fixture; restart the preview server to reset it.

The demo streams synthetic windows over QUIC. It does not capture native windows or send input to the host OS, and it cannot run outside a loopback preview.

## Manually deploy in container mode

Use a systemd host with Tailscale, rootless Podman, slirp4netns, and nftables. Create a dedicated unprivileged account and group named `osota` with subordinate UID/GID ranges for Podman. Keep its home separate from `/var/lib/osota`. Use working cgroup v2 delegation for the workspace's resource limits.

1. Join the host and the owner's Mac to the tailnet. Enable MagicDNS and HTTPS certificates, and grant only the owner access to both TCP and UDP port 443 on this node. Check for overlapping broad grants. Osota binds directly to the assigned Tailscale IP, checks the peer through the local `tailscaled` socket, and terminates HTTPS itself. Keep TCP and UDP 443 available on the tailnet path. Funnel and HTTP reverse proxies do not carry this deployment's direct authenticated QUIC path. The node's DNS name is published in the certificate transparency log. [Tailscale certificate setup](https://tailscale.com/docs/how-to/set-up-https-certificates) · [Tailscale grants](https://tailscale.com/docs/features/access-control/grants/grants-explained)
2. Integrate [scripts/osota-egress.nft](scripts/osota-egress.nft) into the host's persistent nftables configuration before starting the workspace. The rules apply to outbound traffic generated by the `osota` UID, including the rootless networking process. They allow replies to incoming desktop connections and block access to local addresses, private IPv4 ranges, and the tailnet. Check that the host uses `tailscale0`, that there is no Tailscale exit node configured for this host, and that your rules also block any site-specific routes to private services. The workspace uses a public IPv4 DNS resolver. [nftables reference](https://netfilter.org/projects/nftables/manpage.html)
3. Build on the deployment server's CPU architecture. Install the assets, binary, image build context, and service unit as root. The system unit grants the app only the capability to bind port 443.

   ```sh
   sudo install -d /opt/osota/bin /opt/osota/web /opt/osota/workspace-image/bin
   sudo install -m 0755 bin/osota /opt/osota/bin/osota
   sudo cp -R web/dist /opt/osota/web/
   sudo install -m 0644 Containerfile /opt/osota/workspace-image/Containerfile
   sudo install -m 0755 bin/osota /opt/osota/workspace-image/bin/osota-linux
   sudo install -m 0644 scripts/osota.service /etc/systemd/system/osota.service
   sudo install -d -m 0750 -o root -g osota /etc/osota /etc/osota/tls
   ```

4. Write `/etc/osota/config` with the host's assigned IPv4 address from `tailscale ip -4`, its complete MagicDNS hostname, and the exact Tailscale login that owns the Mac. These values are examples.

   ```ini
   OSOTA_LISTEN=100.100.100.10:443
   OSOTA_ORIGIN=https://desktop.example.ts.net
   OSOTA_OWNER=owner@example.com
   ```

5. Stage a certificate pair as below, replacing `desktop.example.ts.net` with the same hostname used in `OSOTA_ORIGIN`. Keep the certificate key outside the workspace. [Tailscale cert reference](https://tailscale.com/docs/reference/tailscale-cli#cert)

   ```sh
   osota_host=desktop.example.ts.net
   osota_pair="$(sudo mktemp -d /etc/osota/tls/pair.XXXXXXXX)"
   sudo tailscale cert --min-validity=720h --cert-file="$osota_pair/cert.pem" \
     --key-file="$osota_pair/key.pem" "$osota_host"
   sudo chgrp osota "$osota_pair" "$osota_pair/cert.pem" "$osota_pair/key.pem"
   sudo chmod 0750 "$osota_pair"
   sudo chmod 0640 "$osota_pair/cert.pem" "$osota_pair/key.pem"
   sudo openssl x509 -in "$osota_pair/cert.pem" -noout -checkhost "$osota_host" -checkend 86400
   ```

   Activate the first pair and start the service.

   ```sh
   sudo ln -sT "$osota_pair" /etc/osota/tls/current
   sudo systemctl daemon-reload
   sudo systemctl enable --now osota.service
   ```

6. Start the workspace under `osota` in a user session with working rootless Podman and an active user systemd manager. Start the app service first so it creates the persistent workspace. To start the workspace after reboot, enable lingering for `osota` and enable Podman's user `podman-restart.service`. [Podman run](https://docs.podman.io/en/latest/markdown/podman-run.1.html)

   ```sh
   install -d -m 0700 /var/lib/osota/run
   podman build -t localhost/osota-workspace /opt/osota/workspace-image

   podman run --detach --name osota-workspace --restart=unless-stopped \
     --userns=keep-id --user "$(id -u):$(id -g)" \
     --cap-drop=ALL --security-opt=no-new-privileges --read-only \
     --tmpfs /tmp:rw,nosuid,nodev,mode=1777 \
     --memory=2g --cpus=2 --pids-limit=256 \
     --network=slirp4netns:allow_host_loopback=false,enable_ipv6=false \
     --no-hosts --dns=9.9.9.9 \
     --volume /var/lib/osota/workspace:/workspace:Z \
     --volume /var/lib/osota/run:/run/osota:Z \
     localhost/osota-workspace
   ```

The two bind mounts expose only workspace files and the relay directory. The relay directory's parent stays on the host. The workspace image contains Bash, Git, Node.js, npm, JDK 21, and tmux. The rootless runtime uses the same numeric user ID as the file service, so files created by either app share ownership. Back up `/var/lib/osota/workspace` and `/var/lib/osota/app`. Terminal retains the running shell and recent scrollback across browser reconnects while the workspace container stays up.

Text Editor detects file changes and uses version checks on saves. Terminal programs write directly to the same filesystem. Avoid editing the same file with both apps at the same time, since filesystem writers can race a checked browser save.

### Renew HTTPS

Check certificate expiry regularly. Repeat the staging commands in step 5 before the existing pair expires. Point `current` at the staged directory using a rename. Stop the app while changing the pointer to prevent an in-flight handshake from opening files from different versions. The workspace container can stay running.

```sh
sudo ln -sT "$osota_pair" /etc/osota/tls/next
sudo systemctl stop osota.service
sudo mv -Tf /etc/osota/tls/next /etc/osota/tls/current
sudo systemctl start osota.service
```

Confirm the served certificate from the Mac. Keep the previous pair until the new one is verified so you can restore the pointer if needed.

### Verify on the target host

- Confirm the desktop opens from the owner's Chrome and access fails from outside the tailnet or from another tailnet identity. Check that the app listeners bind only to the assigned tailnet address. Chrome Network should show `h3` for API requests. The first desktop load can use TCP and advertises HTTP/3. Terminal and its reconnects require QUIC.
- Confirm the workspace can resolve and reach public Git and npm services. Confirm it cannot connect to the desktop's hostname, a private tailnet peer, or a host-side network service. Inspect the firewall counters on the host.
- Open a file created in Terminal in Files, save it in Text Editor, and read the saved change in Terminal. Reconnect during a running shell command and confirm its output is retained. Restart the service and verify saved files and notes.
- Measure on the owner's Mac in Chrome over a representative Tailscale connection. Target an interactive desktop within 2 seconds from a signed-in cold load with an empty browser cache, p95 frame intervals at or below 20 ms at 60 Hz while dragging and resizing with all five apps open, and p95 keystroke-to-visible Linux shell echo at or below 150 ms. Record whether the tested route was direct or relayed. [Tailscale connection types](https://tailscale.com/docs/reference/connection-types)
