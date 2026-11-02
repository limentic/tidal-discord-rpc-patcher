/**
 * Discord RPC integration for the official TIDAL desktop app.
 *
 * This module is injected by the tidal-patcher script into the main process.
 * It listens to the same IPC channels the official app already uses for media
 * info and forwards them to Discord as a Rich Presence activity.
 *
 * Mirrors the behaviour of tidal-hifi's Discord integration.
 */

"use strict";

const { ipcMain } = require("electron");

// Same Discord Application ID used by tidal-hifi
const DISCORD_CLIENT_ID = "833617820704440341";

// Discord rejects the whole activity when a text field is longer than this
const MAX_TEXT_LENGTH = 128;

const RECONNECT_INTERVAL_MS = 10_000;

// IPC channel names from the official app (AppEventEnum)
const IPC = {
  MEDIA_ITEM: "playback.current.mediaitem",
  CURRENT_TIME: "playback.current.time",
  PLAYING: "playback.status.playing",
};

// Configurable text (matches tidal-hifi defaults)
const CONFIG = {
  detailsPrefix: "Listening to ",
  buttonText: "Play on TIDAL",
  idleText: "Browsing Tidal",
  showSong: true,
  showIdle: true,
  includeTimestamps: true,
};

// ── State ──────────────────────────────────────────────────────────────────

let mediaItem = null;   // { title, artist, album, duration, imageUrl, url, id }
let currentTime = 0;    // seconds
let skipNextTime = false;
let isPlaying = false;
let DiscordRPC = null;
let rpcClient = null;
let rpcConnecting = false;

// ── Helpers ────────────────────────────────────────────────────────────────

/** Fit Discord RPC strings to 2–128 chars (API requirement). */
function fitText(str) {
  if (!str || typeof str !== "string") return "  ";
  if (str.length > MAX_TEXT_LENGTH) return str.slice(0, MAX_TEXT_LENGTH - 1) + "…";
  return str.length < 2 ? str + " " : str;
}

/** Build a universal TIDAL link from whatever URL the app provides. */
function universalLink(url) {
  if (!url) return undefined;
  // already https://tidal.com/… → keep it
  if (url.startsWith("https://tidal.com")) return url;
  // try to normalise listen.tidal.com → tidal.com
  return url.replace("https://listen.tidal.com", "https://tidal.com");
}

// ── Activity builder ───────────────────────────────────────────────────────

function buildActivity() {
  if (!isPlaying) {
    if (!CONFIG.showIdle) return null;
    return {
      details: fitText(CONFIG.idleText),
      largeImageKey: "tidal-hifi-icon",
      largeImageText: "TIDAL",
      instance: false,
      type: 2, // LISTENING
    };
  }

  if (!mediaItem) return null;

  const activity = {
    details: fitText(`${CONFIG.detailsPrefix}${mediaItem.title || ""}`),
    state: fitText(mediaItem.artist || ""),
    largeImageKey: mediaItem.imageUrl || "tidal-hifi-icon",
    largeImageText: fitText(mediaItem.album || "TIDAL"),
    instance: false,
    type: 2, // LISTENING
  };

  // Timestamps
  if (CONFIG.includeTimestamps && mediaItem.duration > 0) {
    const now = Math.floor(Date.now() / 1000);
    activity.startTimestamp = now - Math.floor(currentTime);
    activity.endTimestamp = activity.startTimestamp + Math.floor(mediaItem.duration);
  }

  // Button linking to the track
  const url = universalLink(mediaItem.url);
  if (url) {
    activity.buttons = [{ label: CONFIG.buttonText, url }];
  }

  return activity;
}

// ── RPC connection ─────────────────────────────────────────────────────────

async function connectRPC() {
  rpcConnecting = true;
  // A client whose connection dropped cannot log in again, so start afresh
  if (rpcClient) rpcClient.destroy().catch(() => {});
  rpcClient = new DiscordRPC.Client({ clientId: DISCORD_CLIENT_ID });

  rpcClient.on("ready", () => {
    console.log("[discord-rpc-inject] Discord RPC connected");
    updateActivity();
  });

  try {
    await rpcClient.login();
  } catch (err) {
    console.error("[discord-rpc-inject] Discord RPC login failed:", err.message);
  } finally {
    rpcConnecting = false;
  }
}

// The library only emits "disconnected" when it closes the connection itself,
// not when Discord quits or restarts, so the connection is polled instead.
function watchConnection() {
  setInterval(() => {
    if (rpcConnecting || rpcClient.isConnected) return;
    console.log("[discord-rpc-inject] Discord RPC not connected – retrying");
    connectRPC();
  }, RECONNECT_INTERVAL_MS);
}

async function updateActivity() {
  if (!rpcClient || !rpcClient.isConnected) return;

  // Awaited so that a request rejected by Discord lands in the catch below
  try {
    const activity = buildActivity();
    if (activity) {
      await rpcClient.user.setActivity(activity);
    } else {
      await rpcClient.user.clearActivity();
    }
  } catch (err) {
    console.error("[discord-rpc-inject] Failed to update activity:", err.message);
  }
}

// ── IPC listeners ──────────────────────────────────────────────────────────

function registerListeners() {
  ipcMain.on(IPC.MEDIA_ITEM, (_event, item) => {
    // Same handling as TIDAL's GameSenseController: on a track change the
    // previous time no longer applies and the next time event is still wrong.
    if (mediaItem && item && mediaItem.id !== item.id) {
      currentTime = 0;
      skipNextTime = true;
    }
    mediaItem = item;
    updateActivity();
  });

  ipcMain.on(IPC.CURRENT_TIME, (_event, time) => {
    if (skipNextTime) {
      skipNextTime = false;
      return;
    }
    const newTime = typeof time === "number" ? time : 0;
    // Detect seek: if time jumps by more than 2 seconds from expected, refresh activity
    const delta = Math.abs(newTime - currentTime);
    const isSeek = delta > 2;
    currentTime = newTime;
    if (isSeek) {
      updateActivity();
    }
  });

  ipcMain.on(IPC.PLAYING, (_event, playing) => {
    isPlaying = !!playing;
    updateActivity();
  });
}

// ── Public entry point ─────────────────────────────────────────────────────

function init() {
  console.log("[discord-rpc-inject] Initialising Discord RPC integration…");

  // Lazy-require so the module is only loaded at runtime
  try {
    DiscordRPC = require("@xhayper/discord-rpc");
  } catch (err) {
    console.error("[discord-rpc-inject] Failed to require @xhayper/discord-rpc:", err.message);
    return;
  }

  registerListeners();
  connectRPC();
  watchConnection();
}

module.exports = { init };
