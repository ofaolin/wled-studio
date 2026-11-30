FROM caddy:2-alpine

LABEL org.opencontainers.image.title="WLED Studio" \
      org.opencontainers.image.description="A lightweight web app for building complex WLED lighting scenes" \
      org.opencontainers.image.source="https://github.com/ofaolin/wled-studio" \
      org.opencontainers.image.licenses="MIT"

ENV PORT=80
COPY Caddyfile /etc/caddy/Caddyfile
COPY entrypoint.sh /usr/local/bin/wled-studio
COPY www /srv

EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
  CMD wget -q --spider "http://127.0.0.1:${PORT}/studio/" || exit 1

ENTRYPOINT ["/usr/local/bin/wled-studio"]
