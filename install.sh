#!/usr/bin/env bash
set -euo pipefail

die() { printf 'Osota installer: %s\n' "$*" >&2; exit 1; }
fetch() { curl --proto '=https' --proto-redir '=https' -fsSL --retry 2 "$@"; }

wait_for_workspace_slot() {
  local container deadline=$((SECONDS + 120))
  while ((SECONDS < deadline)); do
    container=$(docker container ls --all --quiet --filter 'name=^/osota-workspace$') || return 1
    [[ -n $container ]] || return 0
    sleep 2
  done
  return 1
}

main() (
  owner=''
  port=8443
  version=''
  terminal_mode=''
  check=false
  upgrade=false
  while (($#)); do
    case "$1" in
      --owner|--port|--version|--terminal)
        [[ $# -ge 2 ]] || die "$1 requires a value"
        case "$1" in
          --owner) owner=$2 ;;
          --port) port=$2 ;;
          --version) version=$2 ;;
          --terminal) terminal_mode=$2 ;;
        esac
        shift ;;
      --check) check=true ;;
      --upgrade) upgrade=true ;;
      -h|--help)
        printf '%s\n' 'Usage: install.sh [--port 8443] [--owner TAILSCALE_LOGIN] [--version TAG] [--terminal host|container] [--check] [--upgrade]'
        return ;;
      *) die "Unknown option $1" ;;
    esac
    shift
  done

  [[ $(uname -s) == Linux ]] || die 'Run this installer on Linux.'
  uid=$(id -u)
  gid=$(id -g)
  [[ $uid != 0 ]] || die 'Run as the regular Linux account that should operate Osota.'
  case "$(uname -m)" in
    x86_64) arch=amd64 ;;
    aarch64|arm64) arch=arm64 ;;
    *) die 'Supported CPU architectures are x86-64 and ARM64.' ;;
  esac
  if [[ ! $port =~ ^[1-9][0-9]{3,4}$ ]] || ((port < 1024 || port > 65535)); then
    die 'Choose an unprivileged port from 1024 to 65535.'
  fi
  share="$HOME/.local/share/osota"
  state="$HOME/.local/state/osota"
  unit_dir="$HOME/.config/systemd/user"
  runtime=${XDG_RUNTIME_DIR:-/run/user/$uid}
  units=(osota.service osota-workspace.service)

  installed_terminal_mode() {
    local unit="$unit_dir/osota-workspace.service"
    if [[ -f $unit ]]; then
      if grep -Eq '^ExecStart=.* -login-shell( |$)' "$unit"; then printf '%s' host
      elif grep -Eq '^ExecStart=.* --name osota-workspace( |$)' "$unit"; then printf '%s' container
      else return 1
      fi
    elif [[ -f "$state/config" ]]; then
      if grep -qx 'OSOTA_TERMINAL_MODE=host' "$state/config"; then printf '%s' host
      elif grep -Eq '^(OSOTA_TERMINAL_MODE=container|OSOTA_IMAGE=.+)$' "$state/config"; then printf '%s' container
      fi
    fi
  }
  previous_mode=$(installed_terminal_mode) || die 'Could not identify the installed Terminal service.'
  terminal_mode=${terminal_mode:-${previous_mode:-host}}
  [[ $terminal_mode == host || $terminal_mode == container ]] || die 'Choose --terminal host or --terminal container.'

  for dependency in curl tailscale systemctl loginctl python3 openssl sha256sum flock; do
    command -v "$dependency" >/dev/null || die "Install $dependency and run the installer again."
  done
  systemctl --user show-environment >/dev/null || die 'An active systemd user session is required.'
  if [[ $terminal_mode == container || $previous_mode == container ]]; then
    docker_command=$(command -v docker) || die 'Install Docker to manage the container Terminal.'
    [[ $docker_command =~ ^/[a-zA-Z0-9_./-]+$ ]] || die 'Docker must resolve to an executable path.'
    docker info --format '{{.ServerVersion}}' >/dev/null || die 'This account needs access to the running Docker engine.'
  fi
  if [[ $terminal_mode == host ]]; then
    tmux_command=$(command -v tmux) || die 'Install tmux for host Terminal and run the installer again.'
    [[ $tmux_command == /* && -x $tmux_command ]] || die 'tmux must resolve to an executable path.'
    shell=$(getent passwd "$uid" | cut -d: -f7) || die 'Could not look up the host login shell.'
    [[ $shell == /* && -x $shell ]] || die 'Configure an executable login shell for this account.'
    case $shell in */nologin|*/false) die 'This account is configured to reject login shells.' ;; esac
  fi

  identity=$(tailscale status --json | python3 -c '
import json, sys
status = json.load(sys.stdin)
node = status.get("Self") or {}
if status.get("BackendState") != "Running" or not node.get("DNSName"):
    sys.exit("Tailscale must be running with MagicDNS.")
address = next((ip for ip in node.get("TailscaleIPs", []) if "." in ip), "")
profile = status.get("User", {}).get(str(node.get("UserID")), {})
owner = "" if node.get("Tags") else profile.get("LoginName", "")
print(node["DNSName"].rstrip("."), address, owner, sep="\n")
') || die 'Could not read the identity of this Tailscale device.'
  mapfile -t identity_lines <<< "$identity"
  hostname=${identity_lines[0]}
  address=${identity_lines[1]:-}
  owner=${owner:-${identity_lines[2]:-}}
  [[ $hostname =~ ^[a-zA-Z0-9.-]+\.ts\.net$ && $address =~ ^[0-9.]+$ ]] ||
    die 'A MagicDNS hostname and Tailscale IPv4 address are required.'
  [[ $owner =~ ^[a-zA-Z0-9._+@-]+$ ]] || die 'Pass --owner with your Tailscale login on a tagged server.'

  if [[ -z $version ]]; then
    version=$(fetch https://api.github.com/repos/layatai/osota/releases/latest |
      python3 -c 'import json, sys; print(json.load(sys.stdin)["tag_name"])')
  fi
  [[ $version =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$ ]] || die 'Invalid release tag.'
  asset="osota-linux-$arch.tar.gz"
  release_url="https://github.com/layatai/osota/releases/download/$version"
  origin="https://$hostname:$port"

  umask 077
  stage=$(mktemp -d)
  changing=false
  success=false
  declare -gA had_unit was_enabled was_active

  # shellcheck disable=SC2329
  finish() {
    result=$?
    trap - EXIT
    if "$changing" && ! "$success"; then
      printf '%s\n' 'Osota failed to start. Restoring the previous service configuration.' >&2
      set +e
      systemctl --user stop osota-workspace.service osota.service
      for unit in "${units[@]}"; do
        systemctl --user disable "$unit" >/dev/null 2>&1
        if [[ ${had_unit[$unit]} == yes ]]; then
          cp -p "$stage/previous/$unit" "$unit_dir/$unit"
        else
          rm -f -- "$unit_dir/$unit"
        fi
      done
      for path in config current; do
        case $path in config) destination="$state/config" ;; current) destination="$share/current" ;; esac
        if [[ -e "$stage/previous/$path" || -L "$stage/previous/$path" ]]; then
          cp -aT --remove-destination "$stage/previous/$path" "$destination"
        else
          rm -f -- "$destination"
        fi
      done
      systemctl --user daemon-reload
      for unit in "${units[@]}"; do
        if [[ ${was_enabled[$unit]} == yes ]]; then systemctl --user enable "$unit"; fi
        if [[ ${was_active[$unit]} == yes ]]; then
          if [[ $unit == osota-workspace.service && ( $previous_mode == container || $terminal_mode == container ) ]] && ! wait_for_workspace_slot; then
            printf '%s\n' 'Docker still holds the workspace name. The previous Terminal could not restart.' >&2
            continue
          fi
          systemctl --user start "$unit"
        fi
      done
    fi
    rm -rf -- "$stage"
    exit "$result"
  }
  trap finish EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM

  printf 'Downloading Osota %s for Linux %s...\n' "$version" "$arch"
  fetch "$release_url/$asset.sha256" -o "$stage/checksum"
  read -r digest published_name < "$stage/checksum"
  [[ $digest =~ ^[a-f0-9]{64}$ && $published_name == "$asset" ]] || die 'Invalid release checksum file.'
  fetch "$release_url/$asset" -o "$stage/$asset"
  printf '%s  %s\n' "$digest" "$stage/$asset" | sha256sum -c --status || die 'Release checksum mismatch.'
  mkdir "$stage/bundle"
  python3 - "$stage/$asset" "$stage/bundle" <<'PY'
import pathlib, sys, tarfile
with tarfile.open(sys.argv[1], "r:gz") as archive:
    members = archive.getmembers()
    for member in members:
        path = pathlib.PurePosixPath(member.name)
        if path.is_absolute() or ".." in path.parts or not (member.isdir() or member.isfile()):
            sys.exit("Invalid release archive member")
    archive.extractall(sys.argv[2], members=members)
PY
  bundle="$stage/bundle"
  [[ -f "$bundle/bin/osota-linux" && -f "$bundle/web/dist/index.html" && -f "$bundle/scripts/user-units/osota.service" ]] ||
    die 'The release archive is incomplete.'
  cp "$bundle/scripts/user-units/osota.service" "$stage/osota.service"
  if [[ $terminal_mode == host ]]; then
    [[ -f "$bundle/scripts/user-units/osota-host-terminal.service" ]] || die 'Choose --terminal container for this release.'
    cp "$bundle/scripts/user-units/osota-host-terminal.service" "$stage/osota-workspace.service"
  else
    [[ -f "$bundle/Containerfile" && -f "$bundle/scripts/user-units/osota-workspace.service" ]] ||
      die 'The release archive is missing its container Terminal files.'
    sed "s|@DOCKER@|$docker_command|g" "$bundle/scripts/user-units/osota-workspace.service" > "$stage/osota-workspace.service"
  fi
  if "$check"; then
    printf 'Osota %s is ready to install at %s with %s Terminal.\n' "$version" "$origin" "$terminal_mode"
    return
  fi

  mkdir -p "$share/releases" "$state/tls" "$unit_dir"
  exec 9>"$state/install.lock"
  flock -n 9 || die 'Another Osota install is running.'
  [[ $(installed_terminal_mode) == "$previous_mode" ]] || die 'The installed Terminal changed. Rerun the installer.'
  image="localhost/osota-workspace:$version"
  release="$share/releases/$version"
  printf '%s\n' "OSOTA_LISTEN=$address:$port" "OSOTA_ORIGIN=$origin" "OSOTA_OWNER=$owner" \
    "OSOTA_TERMINAL_MODE=$terminal_mode" > "$stage/config"
  if [[ $terminal_mode == host ]]; then
    printf '%s\n' "OSOTA_LOGIN_SHELL=$shell" "OSOTA_TMUX=$tmux_command" >> "$stage/config"
  else
    printf '%s\n' "OSOTA_IMAGE=$image" "OSOTA_USER=$uid:$gid" >> "$stage/config"
  fi

  same=true
  if [[ $(readlink "$share/current" || true) != "$release" ]] || ! cmp -s "$stage/config" "$state/config"; then same=false; fi
  for unit in "${units[@]}"; do
    if ! cmp -s "$stage/$unit" "$unit_dir/$unit"; then same=false; fi
  done
  if ! "$same" && ! "$upgrade" &&
    [[ -e "$state/config" || -L "$share/current" || -e "$unit_dir/osota.service" || -e "$unit_dir/osota-workspace.service" ]]; then
    die 'An Osota installation already exists. Pass --upgrade to replace its service configuration.'
  fi

  if [[ -e "$release" ]]; then
    [[ -x "$release/osota" && -f "$release/web/index.html" && $(cat "$release/bundle.sha256") == "$digest" ]] ||
      die "The existing $version release does not match this bundle."
  else
    prepared=$(mktemp -d "$share/releases/.install.XXXXXX")
    install -m 700 "$bundle/bin/osota-linux" "$prepared/osota"
    cp -a "$bundle/web/dist" "$prepared/web"
    printf '%s\n' "$digest" > "$prepared/bundle.sha256"
    mv -T "$prepared" "$release"
  fi

  if [[ $terminal_mode == container ]]; then
    image_digest=$(docker image inspect --format '{{index .Config.Labels "io.osota.bundle"}}' "$image" 2>/dev/null) || {
      printf '%s\n' 'Building the isolated Terminal workspace...'
      docker build -f "$bundle/Containerfile" --label "io.osota.bundle=$digest" -t "$image" "$bundle"
      image_digest=$digest
    }
    [[ $image_digest == "$digest" ]] || die "The existing workspace image for $version does not match this bundle."
  fi

  tls="$state/tls"
  if [[ ! -r "$tls/key.pem" ]] ||
    ! openssl x509 -in "$tls/cert.pem" -noout -checkhost "$hostname" -checkend 86400 >/dev/null 2>&1; then
    tailscale cert --cert-file="$stage/cert.pem" --key-file="$stage/key.pem" "$hostname" ||
      die 'Tailscale could not issue a certificate. Enable HTTPS certificates and give this account certificate permission.'
    install -m 600 "$stage/cert.pem" "$tls/cert.pem"
    install -m 600 "$stage/key.pem" "$tls/key.pem"
  fi
  if [[ $(loginctl show-user "$uid" -p Linger --value) != yes ]]; then
    loginctl --no-ask-password enable-linger "$uid" ||
      die "Enable systemd lingering for your account with sudo loginctl enable-linger $uid, then retry."
  fi

  if ! "$same"; then
    mkdir "$stage/previous"
    for unit in "${units[@]}"; do
      had_unit[$unit]=no
      was_enabled[$unit]=no
      was_active[$unit]=no
      if [[ -f "$unit_dir/$unit" ]]; then
        cp -p "$unit_dir/$unit" "$stage/previous/$unit"
        had_unit[$unit]=yes
      fi
      if systemctl --user is-enabled --quiet "$unit"; then was_enabled[$unit]=yes; fi
      if systemctl --user is-active --quiet "$unit"; then was_active[$unit]=yes; fi
    done
    if [[ -e "$state/config" ]]; then cp -p "$state/config" "$stage/previous/config"; fi
    if [[ -L "$share/current" ]]; then cp -a "$share/current" "$stage/previous/current"; fi
    changing=true
    if [[ ${was_active[osota-workspace.service]} == yes ]]; then systemctl --user stop osota-workspace.service; fi
    if [[ ${was_active[osota.service]} == yes ]]; then systemctl --user stop osota.service; fi
    for unit in "${units[@]}"; do
      install -m 600 "$stage/$unit" "$unit_dir/$unit"
    done
    install -m 600 "$stage/config" "$state/config"
    ln -sfnT "$release" "$share/current"
    systemctl --user daemon-reload
  fi

  systemctl --user enable --now osota.service
  for _ in {1..20}; do
    [[ -d "$state/data/workspace" ]] && break
    sleep 1
  done
  [[ -d "$state/data/workspace" ]] || die 'The desktop did not create its workspace.'
  if [[ $terminal_mode == container || $previous_mode == container ]] &&
    ! systemctl --user is-active --quiet osota-workspace.service; then
    wait_for_workspace_slot || die 'Docker did not release the osota-workspace container name.'
  fi
  systemctl --user enable --now osota-workspace.service
  ready=false
  for _ in {1..20}; do
    if [[ -S "$runtime/osota/terminal.sock" ]] &&
      systemctl --user is-active --quiet osota.service &&
      systemctl --user is-active --quiet osota-workspace.service &&
      (exec 3<>"/dev/tcp/$address/$port") 2>/dev/null; then
      ready=true
      break
    fi
    sleep 1
  done
  "$ready" || die 'The desktop or Terminal did not become ready. Check journalctl --user -u osota.service -u osota-workspace.service.'
  success=true
  printf 'Osota %s is running at %s with %s Terminal.\n' "$version" "$origin" "$terminal_mode"
)

main "$@" </dev/null
