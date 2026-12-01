# WLED Studio

A lightweight web app for building complex lighting scenes on a [WLED](https://kno.wled.ge) controller — layered patterns, effects with live previews, holiday color sets, scenes, playlists and folders — without doing grouping/spacing/offset math by hand.

It's a single static page (`www/index.html` + `www/effects.js`, no build step, no dependencies) served by a tiny Caddy container that also reverse-proxies your WLED controller, so the page and WLED's API share one origin: no CORS, nothing to configure in the browser.

## Run it

```bash
docker run -d --name wled-studio --restart unless-stopped \
  -p 8080:80 -e WLED_HOST=192.168.1.50 \
  ghcr.io/ofaolin/wled-studio:latest
```

Then open `http://<docker host>:8080/studio/`. Everything else on that port (`/`, `/json/*`, `/ws`) is WLED's own UI and API, passed straight through.

Or with Compose — edit `WLED_HOST` in [`docker-compose.yml`](docker-compose.yml), then `docker compose up -d`. To build the image yourself instead of pulling it, use `build: .`.

| Variable | Default | |
|---|---|---|
| `WLED_HOST` | *(required)* | The controller's address: `192.168.1.50`, `wled.local`, or `host:port` |
| `PORT` | `80` | Port to listen on inside the container (handy with `network_mode: host`) |

Give the controller a DHCP reservation so its address doesn't change. Images are published for `amd64`, `arm64` and `arm/v7` (Raspberry Pi).

**Without Docker:** the page also works opened from anywhere with `?host=<wled ip>` (e.g. `index.html?host=192.168.1.50`), as long as the browser can reach the controller directly.

## Using it

- **Layers** are WLED segments (up to 32). Each has a quick effect editor; ✎ opens every setting.
- **Build a pattern…** takes a list of colors and lays them out along the strip — *Repeat pattern* interleaves them (red-green-white-…), *Split into zones* gives each color its own block. 80+ color sets are built in (everyday, holidays, church year, sports teams), and you can save your own.
- Two strips: **On the lights now** (WLED's live view) and **Your build**, a draft that only reaches the lights when you send it from the *Draft build* tab. The build strip can animate its effects in the browser — look-alike re-implementations of ~110 of WLED's 1D effects using the controller's real palettes (approximate; audio-reactive and 2D effects preview as still colors). It applies the controller's color gamma so the preview matches the lights.
- **Scenes** and **Playlists** are ordinary WLED presets, so they also work from WLED's own UI, Home Assistant, buttons and schedules.
- **Custom effect…** makes animations WLED doesn't have, frame by frame: pick a motion (grow from center, close in from the ends, wipe, back and forth, sparkle in, chase, flash), your colors, block size and timing, then fine-tune any frame by painting it. It plays in every block along the strip. Saving stores each frame as a WLED preset plus a playlist that loops them, so the effect runs on the controller by itself (and shows up as a playlist in WLED's UI and Home Assistant); the frame presets are hidden from the studio's Scenes list, and the recipe is kept in `/wled-studio.json` so it can be reopened and edited. An effect uses one preset slot per frame (WLED has 250), and steps can be as short as 0.1 s. Saving or deleting an effect stops anything that's playing, keeps a copy of the controller's `presets.json` as `/wled-studio-presets-backup.json`, and writes the new version in a single upload — WLED writes presets sent one by one with their own content straight to flash, which can corrupt `presets.json` when many are sent in a row or a playlist is reading the file. If `presets.json` is already damaged, the studio refuses to write to it.
- Favorite effects and colors, your own color sets and scene/playlist folders are stored on the controller itself in `/wled-studio.json` (written through WLED's `/upload`), so every device sees the same ones.

**On a phone:** open it in Safari → Share → *Add to Home Screen*. It gets its own pixel-art icon and opens full-screen.

## Several people at once

Any number of phones and computers can use the studio at the same time:

- The container passes requests to the controller **one at a time**, from every device (an ESP32 turns away overlapping requests and stops answering when its few connections are used up). It keeps no idle connections to it, times out requests that hang, and ends the live view every 5 minutes so a sleeping phone can't hold one forever (the page reconnects by itself).
- Every studio write — scenes, playlists, custom effects, deletes, favorites/folders/color sets — takes a short **lock** (`/wled-studio.lock` on the controller), re-reads the latest file, applies only its own change and writes it back in one upload. Two people saving at once take turns ("Waiting for another device…") instead of undoing each other. Presets are never written with WLED's immediate per-preset saves, which can corrupt `presets.json`; a copy of the previous file is kept as `/wled-studio-presets-backup.json`.
- Changes show right away and are **kept in the browser**: settings changes are queued and written in batches, an unsent draft and an unsaved custom effect survive a reload, and the last-seen scenes and settings show instantly while fresh copies load. Changes made on other devices appear within about 45 seconds.
- WLED sends its **live view** to one device at a time. The others show "showing on another device" with a *Watch here* button, and take it back automatically when that device leaves.

Changes made in WLED's own UI or Home Assistant at the same moment as a studio save aren't covered by the lock.

## Development

Edit `www/` and reload — or run `docker compose up` with `build: .` and a bind mount of `./www:/srv`. The icon art is drawn by `tools/make-icon.py` into `www/icon.svg`, `brush.svg` and `title.svg`; render the PNGs (`apple-touch-icon.png`/`icon-192.png` at 192px, `icon-512.png`, `favicon-32.png`) from `icon.svg` at whole-number scales so the pixels stay crisp.

Pushes to `main` publish `ghcr.io/ofaolin/wled-studio:latest`; `v*` tags publish versioned images.

## License

MIT
