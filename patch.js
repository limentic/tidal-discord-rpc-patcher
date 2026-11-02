#!/usr/bin/env node

/**
 * TIDAL Desktop App – Discord RPC Patcher
 *
 * Usage:
 *   node patch.js [--unpatch]
 *
 * Patches the official TIDAL desktop app's asar to inject Discord Rich Presence.
 * Creates a backup of the original asar before patching.
 *
 * Requirements:
 *   npm install @electron/asar @xhayper/discord-rpc
 * (run from the tidal-discord-rpc-patcher directory)
 */

"use strict";

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

// ── Configuration ──────────────────────────────────────────────────────────

const TIDAL_APP =
  process.platform === "darwin"
    ? "/Applications/TIDAL.app/Contents/Resources"
    : process.platform === "win32"
      ? path.join(
          process.env.LOCALAPPDATA || "",
          "TIDAL",
          "resources",
        )
      : path.join("/opt", "tidal-hifi", "resources"); // fallback

const ASAR_PATH = path.join(TIDAL_APP, "app.asar");
const ASAR_BACKUP = path.join(TIDAL_APP, "app.asar.bak");
const EXTRACT_DIR = path.join(require("os").tmpdir(), "tidal-patcher-extract");
const PATCHED_ASAR = path.join(require("os").tmpdir(), "tidal-patched.asar");
const DEPS_STAGING_DIR = path.join(require("os").tmpdir(), "tidal-patcher-deps");

// The sentinel we inject into main.js so we can detect / remove it later.
const INJECT_MARKER = "// [discord-rpc-inject]";
const INJECT_CODE = [
  INJECT_MARKER,
  `try { require('./discord-rpc-inject').init(); } catch (_e) { console.error('[discord-rpc-inject] Failed to init:', _e); }`,
].join("\n");

// Path to the module we copy into the extracted app
const RPC_MODULE_SRC = path.join(__dirname, "discord-rpc-inject.js");

// ── Helpers ────────────────────────────────────────────────────────────────

function log(msg) {
  console.log(`[patcher] ${msg}`);
}

function die(msg) {
  console.error(`[patcher] ERROR: ${msg}`);
  process.exit(1);
}

function requireAsar() {
  try {
    return require("@electron/asar");
  } catch {
    die(
      "@electron/asar is not installed.\n  Run: npm install   (inside the tidal-discord-rpc-patcher folder)",
    );
  }
}

// ── Extract ────────────────────────────────────────────────────────────────

function extractAsar(asar) {
  log(`Extracting ${ASAR_PATH} → ${EXTRACT_DIR}`);
  if (fs.existsSync(EXTRACT_DIR)) {
    fs.rmSync(EXTRACT_DIR, { recursive: true, force: true });
  }
  asar.extractAll(ASAR_PATH, EXTRACT_DIR);
}

// Top-most entries the archive keeps beside it in app.asar.unpacked
// (TIDALPlayer, TIDAL Connect...). The repacked archive must flag them the
// same way, otherwise they end up packed inside it.
function readUnpackedEntries(asar) {
  const unpacked = asar
    .listPackage(ASAR_PATH, { isPack: true })
    .filter((line) => line.startsWith("unpack"))
    .map((line) => line.replace(/^unpack\s*:\s*\//, ""));
  return unpacked.filter((entry) => !unpacked.includes(path.dirname(entry)));
}

// ── Patch main.js ──────────────────────────────────────────────────────────

function patchMainJs() {
  const mainPath = path.join(EXTRACT_DIR, "app", "main.js");
  if (!fs.existsSync(mainPath)) {
    die(`Cannot find ${mainPath}`);
  }

  let src = fs.readFileSync(mainPath, "utf8");

  if (src.includes(INJECT_MARKER)) {
    log("main.js already patched – skipping injection.");
    return;
  }

  // Inject right after "use strict"; at the top of the file.
  const needle = `"use strict";`;
  const idx = src.indexOf(needle);
  if (idx === -1) {
    die("Could not find injection point in main.js");
  }

  src =
    src.slice(0, idx + needle.length) +
    "\n" +
    INJECT_CODE +
    "\n" +
    src.slice(idx + needle.length);

  fs.writeFileSync(mainPath, src, "utf8");
  log("main.js patched.");
}

// ── Copy the RPC module ────────────────────────────────────────────────────

function copyRpcModule() {
  const dest = path.join(EXTRACT_DIR, "app", "discord-rpc-inject.js");
  fs.copyFileSync(RPC_MODULE_SRC, dest);
  log("discord-rpc-inject.js copied.");
}

// ── Install @xhayper/discord-rpc into extracted node_modules ───────────────

// TIDAL is built with pnpm and its package.json uses "catalog:" versions that
// npm rejects, so the package is installed in an empty staging folder. Its
// dependencies are nested under it to leave TIDAL's own modules untouched.
function installDiscordRpc() {
  const nmDir = path.join(EXTRACT_DIR, "node_modules", "@xhayper", "discord-rpc");
  if (fs.existsSync(nmDir)) {
    log("@xhayper/discord-rpc already present in extracted node_modules.");
    return;
  }

  log("Installing @xhayper/discord-rpc into extracted app...");
  fs.rmSync(DEPS_STAGING_DIR, { recursive: true, force: true });
  fs.mkdirSync(DEPS_STAGING_DIR, { recursive: true });
  fs.writeFileSync(path.join(DEPS_STAGING_DIR, "package.json"), '{ "private": true }\n');
  execSync("npm install --no-audit --no-fund @xhayper/discord-rpc", {
    cwd: DEPS_STAGING_DIR,
    stdio: "inherit",
  });

  const stagedModules = path.join(DEPS_STAGING_DIR, "node_modules");
  const stagedRpc = path.join(stagedModules, "@xhayper", "discord-rpc");
  fs.cpSync(stagedRpc, nmDir, { recursive: true });
  fs.rmSync(stagedRpc, { recursive: true, force: true });

  for (const entry of fs.readdirSync(stagedModules)) {
    if (entry.startsWith(".")) continue; // .bin, .package-lock.json
    fs.cpSync(path.join(stagedModules, entry), path.join(nmDir, "node_modules", entry), {
      recursive: true,
    });
  }

  fs.rmSync(DEPS_STAGING_DIR, { recursive: true, force: true });
}

// ── Repack ─────────────────────────────────────────────────────────────────

function repackAsar(asar) {
  // Backup
  if (!fs.existsSync(ASAR_BACKUP)) {
    log(`Backing up original asar → ${ASAR_BACKUP}`);
    try {
      fs.copyFileSync(ASAR_PATH, ASAR_BACKUP);
    } catch {
      log("Cannot write backup directly – trying with sudo...");
      execSync(`sudo cp "${ASAR_PATH}" "${ASAR_BACKUP}"`, { stdio: "inherit" });
    }
  } else {
    log("Backup already exists – keeping it.");
  }

  const unpacked = readUnpackedEntries(asar);
  const pattern = unpacked.length > 1 ? `{${unpacked.join(",")}}` : unpacked[0];
  const options = pattern ? { unpack: path.join(EXTRACT_DIR, pattern), unpackDir: pattern } : {};

  log("Repacking asar (this may take a moment)...");
  asar.createPackageWithOptions(EXTRACT_DIR, PATCHED_ASAR, options).then(() => {
    log("Asar built at temp location.");

    // Copy next to the original then rename over it (may need sudo): a running
    // TIDAL keeps its open archive intact instead of reading a half-written one.
    const tmpAsar = `${ASAR_PATH}.tmp`;
    try {
      fs.copyFileSync(PATCHED_ASAR, tmpAsar);
      fs.renameSync(tmpAsar, ASAR_PATH);
    } catch {
      log("Cannot write asar directly – trying with sudo...");
      execSync(`sudo cp "${PATCHED_ASAR}" "${tmpAsar}" && sudo mv "${tmpAsar}" "${ASAR_PATH}"`, {
        stdio: "inherit",
      });
    }

    // Cleanup
    fs.rmSync(EXTRACT_DIR, { recursive: true, force: true });
    try { fs.unlinkSync(PATCHED_ASAR); } catch { /* ignore */ }
    // Same files as the app's app.asar.unpacked, which they were extracted from
    fs.rmSync(`${PATCHED_ASAR}.unpacked`, { recursive: true, force: true });
    log("Temp files cleaned up.");
    log("Done! Restart TIDAL and check your Discord status.");
  });
}

// ── Unpatch ────────────────────────────────────────────────────────────────

function unpatch() {
  if (!fs.existsSync(ASAR_BACKUP)) {
    die("No backup found – nothing to unpatch.");
  }
  log("Restoring original asar from backup...");
  // A rename replaces the archive in one step, see repackAsar()
  try {
    fs.renameSync(ASAR_BACKUP, ASAR_PATH);
  } catch {
    log("Cannot write directly – trying with sudo...");
    execSync(`sudo mv "${ASAR_BACKUP}" "${ASAR_PATH}"`, { stdio: "inherit" });
  }
  log("Original asar restored. Restart TIDAL to remove Discord RPC.");
}

// ── Main ───────────────────────────────────────────────────────────────────

function main() {
  const args = process.argv.slice(2);

  if (args.includes("--unpatch")) {
    unpatch();
    return;
  }

  if (!fs.existsSync(ASAR_PATH)) {
    die(`TIDAL app not found at ${ASAR_PATH}`);
  }

  if (!fs.existsSync(RPC_MODULE_SRC)) {
    die(`discord-rpc-inject.js not found at ${RPC_MODULE_SRC}`);
  }

  const asar = requireAsar();

  extractAsar(asar);
  patchMainJs();
  copyRpcModule();
  installDiscordRpc();
  repackAsar(asar);
}

main();
