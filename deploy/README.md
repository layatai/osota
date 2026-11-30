# Osota on dellom

The first deployment went live on 2026-11-30 at [Osota on dellom](https://dellom.tailda4c05.ts.net:8443). The service binds TCP and UDP on dellom’s Tailscale address at port 8443. The existing Funnel listener uses port 443.

## Deployment record

- Verified the trusted SSH host key, Omarchy Linux on x86-64, the configured Tailscale owner, and the available user systemd manager and Docker socket.
- Verified source commit `3f1cdb5853c8fb0e32b5a3abd15ecb89d1fada1a` from its Git archive. Go race tests and vet passed natively on dellom. Bun 1.3.14 installed from the frozen lockfile, type-checked the frontend, ran both tests, and built the assets.
- Installed a static Linux amd64 binary cross-compiled from the verified archive with Go 1.27.4. The installed desktop and workspace relay both matched SHA-256 `402a0a5594f11b88d2b78959beee62ca502d83221baffb6430c1a05dcd994257`.
- Used Ansible to enable `osota.service` and `osota-workspace.service` under the login user’s linger-enabled systemd manager. Both were active with zero restarts after browser verification.
- Built `localhost/osota-workspace:3f1cdb5-live` on dellom. Docker reported image `sha256:b4415746612a9c29ac479f1e1a68953a21769f27c4b7cc96bb4f30a9ad73e53c` running with a read-only root filesystem and UID/GID 1000. Git 2.47.3, Node 22.23.5, npm 10.9.9, JDK 21.0.13.1, and tmux 3.5a ran inside it.

The Terminal container uses Docker’s `none` network. Remote Git clones and external package downloads are unavailable from this deployment. The workspace and notes persist under `~/.local/state/osota/data`. The Tailscale certificate and key are under `~/.local/state/osota/tls`. The deployed certificate expires on February 10, 2027.

## Live verification

Chrome 158 on the Mac used a direct Tailscale route. Tailscale ping reported 5–9 ms. Chrome opened the page over HTTP/2, requested Files over HTTP/3 with status 200, and established Terminal over WebTransport. A shell command completed while Chrome was away. Reconnect restored its output and subsequent input went to the same shell PID.

| Measure | Target | Observed |
| --- | ---: | ---: |
| Cold start to interactive | ≤ 2 s | 41.1–186.3 ms across 5 loads |
| Window drag frame interval, p95 | ≤ 20 ms | 16.7 ms across 174 samples |
| Window resize frame interval, p95 | ≤ 20 ms | 16.8 ms across 149 samples |
| Terminal echo, p95 | ≤ 150 ms | 63.7 ms across 50 keystrokes |

The first load used a fresh Chrome profile. The four reloads used an empty, disabled browser cache. All five apps were open during the drag and resize tests, with a median frame interval of 16.7 ms.

## Repeat deployment and verification

Stage the tested release on dellom with `SOURCE_COMMIT`, `bin/osota-linux`, and `web/dist`. Build the workspace image from its Containerfile. Supply the playbook variables `osota_revision`, `osota_commit`, `osota_listen`, `osota_origin`, and `osota_owner` in a local extra-vars file. Use `osota_build` or `osota_image` to select a different verified staging path or tag.

```sh
uvx --from ansible-core ansible-playbook -i dellom, deploy/dellom.yml \
  --ssh-common-args='-o StrictHostKeyChecking=yes -o BatchMode=yes' \
  -e @data/dellom-deploy.json

playwright-cli -s=od-live open https://dellom.tailda4c05.ts.net:8443 --browser chrome
playwright-cli -s=od-live run-code "$(cat deploy/chrome-check.js)"
playwright-cli -s=od-live close
```

The Chrome check types sample keystrokes and two probe commands into the shared Terminal session. Run it while that shell is idle.

## GitHub installer upgrade on 2026-11-30

- Ran the v0.1.0 GitHub installer against the existing deployment. Docker held the old workspace container name after systemd stopped the service. The installer restored the previous user units and the desktop returned HTTP 200. Copies of the previous units are under `~/.local/state/osota/before-v0.1.0.SlHlUe` on dellom.
- Reproduced the delayed container cleanup in the installer fixture. Published v0.1.1 from commit `3e6ad41` with a bounded wait for Docker to release the name during upgrade and rollback.
- Installed v0.1.1 from GitHub. The running executable matched the published Linux amd64 bundle, and the Terminal uses image `sha256:228065dc3381d7e26ff8a93193e44f3537b8baa63b00ba9c2e0555aa5b006bc7`. The workspace and Notes directories retained their original filesystem identities.
- Verified both services active with zero restarts. In Chrome over Tailscale, created, saved, reopened, and removed a temporary file over HTTP/3.

## Home in Files on 2026-11-30

- Resolved the requested home folder to `/home/tai`. Applied the `Home` location with Ansible in `~/.local/state/osota/data/app/folders.json` as mode `0600`.
- Published and installed Osota v0.2.0 from commit `9fc032a`. Verified the release binary and preserved the existing Workspace and Notes directories. The Terminal container continues to mount the Osota workspace and relay socket.
- Created a temporary file directly in the host’s home, then opened, saved, and reopened it in Chrome over Tailscale. Verified the change on the original host file and removed the test file through Files. Verified HTTP/3 and an HTTP 403 response when Home requested Osota’s private data directory.

## Files transfers and context menus on 2026-11-30

- Published and installed Osota v0.3.0 from `f4080d7`. Verified the running binary against the Linux amd64 release and the workspace image `sha256:d6802490e207d3852072ae4423030aadca51bc7257ceb3d67b78b247bacdb365`. The existing Home configuration, workspace directory, and Notes directory were preserved.
- In Chrome over Tailscale, verified rename, copy, and move for both files and folders across Home and Workspace. Verified right-click and keyboard context menus in Files, on the desktop, on window titles, and in the dock.
- The first browser run canceled a pending copy at the locator deadline. The successful run waited for the HTTP/3 transfer response before checking the rows, then verified file contents and paths directly on dellom. The run removed both temporary test folders.
- Confirmed both services active with zero restarts after the upgrade.

## Host Terminal migration on 2026-11-30

- Published and installed v0.4.0 from `cd4c65b` with the explicit host Terminal migration. The previous workspace shell was idle. The release binary and separate host Terminal relay were verified. Home configuration, Workspace files, and Notes retained their original storage. The previous release and container image were retained for rollback.
- Verified a native Bash in Chrome over Tailscale as `tai` on `dellom` in `/home/tai`. Read-only Docker access worked and the Codex installer URL returned HTTP 200 using host curl. The relay runs as UID 1000 with the account’s existing groups and privilege policy.
- Edited a temporary host file with Terminal and Text Editor. Verified drag-and-drop moves for the file and a folder over HTTP/3, compared their actual host contents, and cleaned up the synthetic items. An earlier mouse probe selected a different file and exited before saving. The passing check verified the exact path before editing.
- Verified the same running shell PID and a command’s retained output after a browser disconnect and desktop-service restart. Both services were active with zero automatic restarts afterward.
- Re-ran the baseline Chrome gates over Tailscale. The slowest of five cold loads was 142.4 ms. Drag and resize p95 were both 16.7 ms. Terminal echo p95 was 47.7 ms over 50 keystrokes. Chrome used HTTP/3 for Files and WebTransport for Terminal.

## Main desktop deployment on 2026-11-30

- Built the frontend from the clean `origin/main` archive at `10354f473fcb7ed5f882c73b36fb977d1a64ff54`. Bun type-checking, build, and all six tests passed. The changes since v0.4.0 are frontend-only.
- Deployed `main-10354f4` with Ansible. Verified the frontend bundle SHA-256 `32137f6ecff3852a76b4ffe901b28a037778dd14ea0b33cc85a2161b48c8468c` and the served entry point SHA-256 `d32e17de660079d58a1793d7316a6c561105e80b3dc9100f1f4419ac8d105819`. Reused the verified backend and restarted the desktop service. The host Terminal service kept PID 1525394. The v0.4.0 release remains available for rollback.
- In Chrome over Tailscale, opened Calendar and navigated months, opened Calculator through the launcher and verified 2 + 2, read Home through Files over HTTP/3, and confirmed Terminal connected over QUIC.

## Settings and project skills deployment on 2026-11-30

- Verified the combined tree of Settings PR #6 and project skills PR #7 in an isolated checkout. Go race tests, type-checking, all six frontend tests, and the frontend build passed. The mock server served the desktop and both file locations.
- Merged #6 and #7 into GitHub main. The resulting commit `2ec83de0c8499497bc6165c23de8711d8a2d8a80` matched the tested tree. Deployed with Ansible, reused the verified backend, and restarted the desktop service. The Terminal service kept PID 1525394.
- Verified Settings launches, reports the browser connection, and applies and retains a wallpaper change across reload in the test profile. Verified Calendar, Files → Home over HTTP/3, and Terminal over QUIC in Chrome through Tailscale.
