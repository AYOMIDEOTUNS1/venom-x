"use strict";

require("dotenv").config();

const fs = require("fs");
const path = require("path");
const http = require("http");
const pino = require("pino");

const PORT = process.env.PORT || 8485;
const logger = pino({ level: "silent" });

if (!global.__VENOM) {
  global.__VENOM = {
    tgStarted: false,
    waStarting: false,
    sock: null,
    baileys: null,
    reconnectTimer: null,
    waitTimer: null
  };
}

// ======================
// AUTH
// ======================
const AUTH_DIR = process.env.AUTH_DIR || path.join(process.cwd(), "auth_info_baileys");
try { fs.mkdirSync(AUTH_DIR, { recursive: true }); } catch (e) {}
console.log("AUTH_DIR =", AUTH_DIR);

// ======================
// HTTP
// ======================
http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("VENOM X online\n");
}).listen(PORT, () => console.log("HTTP on port", PORT));

// ======================
// LOAD BAILEYS
// ======================
async function loadBaileys() {
  if (global.__VENOM.baileys) return global.__VENOM.baileys;
  global.__VENOM.baileys = await import("@whiskeysockets/baileys");
  return global.__VENOM.baileys;
}

// ======================
// VERSION
// ======================
async function resolveWaVersion(B) {
  try {
    if (typeof B.fetchLatestWaWebVersion === "function") {
      const web = await B.fetchLatestWaWebVersion();
      if (web && web.version) {
        console.log("Live WA version:", web.version.join("."), "isLatest:", web.isLatest);
        return web.version;
      }
    }
  } catch (e) {
    console.log("Live version failed:", e.message);
  }

  try {
    if (typeof B.fetchLatestBaileysVersion === "function") {
      const repo = await B.fetchLatestBaileysVersion();
      if (repo && repo.version) {
        console.log("Baileys repo version:", repo.version.join("."));
        return repo.version;
      }
    }
  } catch (e) {
    console.log("Repo version failed:", e.message);
  }

  // Forced recent version
  const fallback = [2, 3000, 1057568012];
  console.log("Using forced version:", fallback.join("."));
  return fallback;
}

// ======================
// RECONNECT
// ======================
function scheduleReconnect(reason, ms) {
  if (global.__VENOM.reconnectTimer) return;

  const delay = ms || 45000;
  console.log("Reconnect in " + Math.round(delay / 1000) + "s (" + reason + ")");

  global.__VENOM.reconnectTimer = setTimeout(() => {
    global.__VENOM.reconnectTimer = null;
    startWhatsApp().catch((err) => {
      console.log("Reconnect failed:", err.message);
      scheduleReconnect("error", 60000);
    });
  }, delay);
}

// ======================
// WAIT LOG
// ======================
function startWaitLog() {
  if (global.__VENOM.waitTimer) return;
  global.__VENOM.waitTimer = setInterval(() => {
    console.log("Waiting for pair 2347077417996 from Telegram");
  }, 90000);
}

function stopWaitLog() {
  if (global.__VENOM.waitTimer) {
    clearInterval(global.__VENOM.waitTimer);
    global.__VENOM.waitTimer = null;
  }
}

// ======================
// HANDLERS
// ======================
function bindHandlers(sock) {
  try {
    require("./handlers/messages")(sock);
  } catch (e) {
    console.log("messages handler:", e.message);
  }

  ["./handlers/antilink", "./handlers/antistatustag"].forEach((p) => {
    try {
      const h = require(p);
      if (typeof h === "function") h(sock);
    } catch (e) {
      console.log("Handler error:", p, e.message);
    }
  });
}

// ======================
// TELEGRAM
// ======================
function startTelegramOnce(sock) {
  if (global.__VENOM.tgStarted) return;

  try {
    const tg = require("./telegram/bot");
    if (typeof tg.startTelegramBot === "function") {
      tg.startTelegramBot(sock);
      global.__VENOM.tgStarted = true;
      console.log("Telegram started");
    } else if (typeof tg.start === "function") {
      tg.start(sock);
      global.__VENOM.tgStarted = true;
      console.log("Telegram started");
    }
  } catch (e) {
    console.log("Telegram error:", e.message);
  }
}

// ======================
// START WHATSAPP
// ======================
async function startWhatsApp() {
  if (global.__VENOM.waStarting) return;
  global.__VENOM.waStarting = true;

  try {
    const B = await loadBaileys();
    const {
      default: makeWASocket,
      useMultiFileAuthState,
      DisconnectReason,
      makeCacheableSignalKeyStore,
      Browsers
    } = B;

    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const version = await resolveWaVersion(B);

    const browser = Browsers && typeof Browsers.macOS === "function"
      ? Browsers.macOS("Chrome")
      : ["Mac OS", "Chrome", "120.0.0"];

    const sock = makeWASocket({
      version,
      logger,
      printQRInTerminal: false,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, logger)
      },
      browser,
      generateHighQualityLinkPreview: false,
      syncFullHistory: false,
      markOnlineOnConnect: false,
      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 60000,
      keepAliveIntervalMs: 30000,
      getMessage: async () => undefined
    });

    global.__VENOM.sock = sock;
    global.sock = sock;

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", (update) => {
      const { connection, lastDisconnect } = update;

      if (connection === "open") {
        stopWaitLog();
        console.log("WhatsApp connected");
        return;
      }

      if (connection === "close") {
        const code = lastDisconnect && lastDisconnect.error && lastDisconnect.error.output
          ? lastDisconnect.error.output.statusCode
          : null;

        console.log("WhatsApp closed. code:", code);

        if (code === DisconnectReason.loggedOut || code === 401) {
          console.log("Logged out. Delete auth folder and pair again.");
          stopWaitLog();
          startWaitLog();
          return;
        }

        if (code === 405) {
          console.log("405 detected - clearing baileys cache");
          global.__VENOM.baileys = null;
          scheduleReconnect("405", 60000);
          return;
        }

        if (code === 515) {
          scheduleReconnect("515", 10000);
          return;
        }

        scheduleReconnect(String(code || "close"), 45000);
      }
    });

    bindHandlers(sock);
    startTelegramOnce(sock);

    if (!(state.creds && state.creds.registered)) {
      startWaitLog();
      console.log("No WA session - pair 2347077417996 from Telegram");
    } else {
      console.log("Using saved session");
    }
  } finally {
    global.__VENOM.waStarting = false;
  }
}

// ======================
// BOOT
// ======================
console.log("=================================");
console.log("VENOM X starting...");
console.log("AUTH:", AUTH_DIR);
console.log("PORT:", PORT);
console.log("=================================");

startWhatsApp().catch((err) => {
  console.error("FATAL:", err.message || err);
  scheduleReconnect("fatal", 20000);
});

process.on("unhandledRejection", (err) => {
  console.log("unhandledRejection:", err && err.message ? err.message : err);
});

process.on("uncaughtException", (err) => {
  console.log("uncaughtException:", err && err.message ? err.message : err);
});
