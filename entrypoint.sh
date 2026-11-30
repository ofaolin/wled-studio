#!/bin/sh
# Fail fast with a clear message instead of a Caddy config error.
if [ -z "${WLED_HOST:-}" ]; then
	echo "wled-studio: set WLED_HOST to your WLED controller's address (e.g. -e WLED_HOST=192.168.1.50)" >&2
	exit 1
fi
echo "wled-studio: proxying to WLED at ${WLED_HOST}, studio on :${PORT:-80}/studio/"
exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
