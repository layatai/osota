FROM docker.io/library/node:22-trixie-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git openjdk-21-jdk-headless tmux \
    && rm -rf /var/lib/apt/lists/*

COPY bin/osota-linux /usr/local/bin/osota
ENV HOME=/workspace
WORKDIR /workspace
USER node

# The relay directory can retain stale socket files after a container stop.
ENTRYPOINT ["/bin/sh", "-ec", "rm -f /run/osota/terminal.sock /run/osota/tmux.sock; exec osota terminal -socket /run/osota/terminal.sock -workspace /workspace"]
