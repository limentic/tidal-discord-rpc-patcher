# tidal-discord-rpc-patcher

Patches the official [TIDAL](https://tidal.com) desktop app to inject Discord Rich Presence support.

This project uses the [tidal-hifi](https://github.com/Mastermindzh/tidal-hifi) Discord Application ID (`833617820704440341`) for simplicity, so Discord displays the tidal-hifi branding.

## Features

- Shows the currently playing song, artist, and album on your Discord profile
- Displays a "Play on TIDAL" button linking to the track
- Shows elapsed/remaining time via timestamps
- Displays an idle status when not playing

## Requirements

- macOS
- [Node.js](https://nodejs.org)
- The official TIDAL desktop app installed (`/Applications/TIDAL.app`)
- Discord running locally (for RPC)

## Installation

```bash
npm install
```

## Usage

### Patch

```bash
npm run patch
```

This will:

1. Extract the TIDAL app's `app.asar`
2. Inject the Discord RPC module into `main.js`
3. Install `@xhayper/discord-rpc` into the app's `node_modules`
4. Create a backup (`app.asar.bak`) and repack the patched asar

Restart TIDAL afterwards to load the patch.

> `sudo` may be required to write to the app directory.

### Unpatch

```bash
npm run unpatch
```

Restores the original `app.asar` from the backup.

## How it works

The patcher extracts the Electron asar archive, injects a `require('./discord-rpc-inject')` call at the top of the app's `main.js`, copies the RPC module into the app, and repacks everything. The injected module listens to TIDAL's existing IPC channels for playback info and forwards it to Discord via Rich Presence.

## Credits

- [tidal-hifi](https://github.com/Mastermindzh/tidal-hifi) — Discord Application ID and integration inspiration
- [@xhayper/discord-rpc](https://github.com/xhayper/discord-rpc) — Discord RPC library
