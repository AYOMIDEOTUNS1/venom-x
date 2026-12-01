"use strict";

/**
 * VENOM X — single entry (Botkeep / Pterodactyl / Render)
 * Fixes:
 *  - Live WA Web version (fixes 405 client_too_old)
 *  - Browsers.macOS("Chrome") for pairing
 *  - AUTH_DIR that works on /home/container
 *  - One Telegram / one WhatsApp start
 *  - Backoff on 405 / 408 / 515 / 401
 */

require("dotenv").config();

const fs = require("fs");
const path = require("path");
const http = require("http");
const pino = require("pino");

const PORT = process.env.PORT || 3000;
const logger = pino({ level: process.env.LOG_LEVEL || "silent" });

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

function resolveAuthDir() {
    const candidates = [
        process.env.AUTH_DIR,
        path.join(process.cwd(), "auth_info_baileys"),
        path.join(__dirname, "auth_info_baileys"),
        path.join("/home/container", "auth_info_baileys")
    ].filter(Boolean);

    for (let i = 0; i < candidates.length; i++) {
        const dir = path.resolve(String(candidates[i]));
        try {
            if (dir === "/data" || dir.startsWith("/data/")) {
                try {
                    fs.accessSync("/data", fs.constants.W_OK);
                } catch (e) {
                    continue;
                }
            }
            fs.mkdirSync(dir, { recursive: true });
            fs.accessSync(dir, fs.constants.W_OK);
            return dir;
        } catch (e) {
            console.log("⚠️ AUTH skip:", dir, e.message);
        }
    }

    const fallback = path.join(process.cwd(), "auth_info_baileys");
    fs.mkdirSync(fallback, { recursive: true });
    return fallback;
}

const AUTH_DIR = resolveAuthDir();
console.log("📁 AUTH_DIR =", AUTH_DIR);

http
    .createServer(function (req, res) {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("VENOM X online\n");
    })
    .listen(PORT, function () {
        console.log("🌐 HTTP on port " + PORT);
    });

function hasCreds() {
    try {
        return fs.existsSync(path.join(AUTH_DIR, "creds.json"));
    } catch (e) {
        return false;
    }
}

async function loadBaileys() {
    if (global.__VENOM.baileys) return global.__VENOM.baileys;
    global.__VENOM.baileys = await import("@whiskeysockets/baileys");
    return global.__VENOM.baileys;
}

/** Prefer live WA Web revision — fixes 405 client_too_old */
async function resolveWaVersion(B) {
    // 1) Live from web.whatsapp.com/sw.js
    if (typeof B.fetchLatestWaWebVersion === "function") {
        try {
            const live = await B.fetchLatestWaWebVersion({});
            if (live && live.version) {
                console.log(
                    "📲 WA Web version (live):",
                    live.version.join(".")
                );
                return live.version;
            }
        } catch (e) {
            console.log("⚠️ fetchLatestWaWebVersion failed:", e.message);
        }
    }

    // 2) Baileys repo version
    if (typeof B.fetchLatestBaileysVersion === "function") {
        try {
            const fb = await B.fetchLatestBaileysVersion();
            if (fb && fb.version) {
                console.log(
                    "📲 WA Web version (baileys):",
                    fb.version.join(".")
                );
                return fb.version;
            }
        } catch (e) {
            console.log("⚠️ fetchLatestBaileysVersion failed:", e.message);
        }
    }

    // 3) Pin (update if WA bumps again)
    const pin = [2, 3000, 1056616254];
    console.log("📲 WA Web version (pinned):", pin.join("."));
    return pin;
}

function scheduleReconnect(reason, ms) {
    if (global.__VENOM.reconnectTimer) return;
    const delay = ms || 20000;
    console.log(
        "🔄 Reconnect in " + Math.round(delay / 1000) + "s (" + reason + ")"
    );
    global.__VENOM.reconnectTimer = setTimeout(function () {
        global.__VENOM.reconnectTimer = null;
        startWhatsApp().catch(function (err) {
            console.log("Reconnect failed:", err.message);
            scheduleReconnect("error", 30000);
        });
    }, delay);
}

function startWaitLog() {
    if (global.__VENOM.waitTimer) return;
    global.__VENOM.waitTimer = setInterval(function () {
        console.log(
            "⏳ WA waiting — pair 2347077417996 from Telegram (no QR)"
        );
    }, 60000);
}

function stopWaitLog() {
    if (global.__VENOM.waitTimer) {
        clearInterval(global.__VENOM.waitTimer);
        global.__VENOM.waitTimer = null;
    }
}

function bindHandlers(sock) {
    try {
        require("./handlers/messages")(sock);
    } catch (e) {
        console.log("⚠️ messages:", e.message);
    }
    ["./handlers/antilink", "./handlers/antistatustag"].forEach(function (p) {
        try {
            const h = require(p);
            if (typeof h === "function") h(sock);
        } catch (e) {}
    });
}

function startTelegramOnce(sock) {
    if (global.__VENOM.tgStarted) {
        console.log("📲 Telegram already running — skip");
        return;
    }
    try {
        const tg = require("./telegram/bot");
        if (typeof tg.startTelegramBot === "function") {
            tg.startTelegramBot(sock);
            global.__VENOM.tgStarted = true;
            console.log("📱 Telegram started (single instance)");
        } else if (typeof tg.start === "function") {
            tg.start(sock);
            global.__VENOM.tgStarted = true;
            console.log("📱 Telegram started (single instance)");
        } else {
            console.log("⚠️ telegram/bot has no start export");
        }
    } catch (e) {
        console.log("⚠️ Telegram:", e.message);
    }
}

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

        // Prefer official browser helper (MACOS platform) — helps pairing / 405
        const browser =
            Browsers && typeof Browsers.macOS === "function"
                ? Browsers.macOS("Chrome")
                : ["Mac OS", "Chrome", "120.0.0"];

        const sock = makeWASocket({
            version: version,
            logger: logger,
            printQRInTerminal: false,
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, logger)
            },
            browser: browser,
            generateHighQualityLinkPreview: false,
            syncFullHistory: false,
            markOnlineOnConnect: false,
            connectTimeoutMs: 60000,
            defaultQueryTimeoutMs: 60000,
            keepAliveIntervalMs: 25000,
            getMessage: async function () {
                return undefined;
            }
        });

        global.__VENOM.sock = sock;
        global.sock = sock;

        sock.ev.on("creds.update", saveCreds);

        sock.ev.on("connection.update", function (update) {
            const { connection, lastDisconnect } = update;

            if (connection === "open") {
                stopWaitLog();
                console.log("✅ WhatsApp connected");
                return;
            }

            if (connection === "close") {
                const code =
                    lastDisconnect &&
                    lastDisconnect.error &&
                    lastDisconnect.error.output &&
                    lastDisconnect.error.output.statusCode;

                console.log("❌ WhatsApp closed. code:", code);

                // 401 logout
                if (code === DisconnectReason.loggedOut || code === 401) {
                    console.log(
                        "🚪 Logged out (401). Delete auth folder + pair again from Telegram."
                    );
                    stopWaitLog();
                    startWaitLog();
                    return;
                }

                // 405 = client too old / rejected handshake
                if (code === 405) {
                    console.log(
                        "⚠️ 405 client_too_old — will refetch live WA version on next start"
                    );
                    // clear baileys cache so version is fetched again
                    global.__VENOM.baileys = null;
                    scheduleReconnect("405", 60000);
                    return;
                }

                // 515 after successful pair
                if (code === 515) {
                    scheduleReconnect("515", 5000);
                    return;
                }

                if (code === 408 || code === 428) {
                    scheduleReconnect(String(code), 20000);
                    return;
                }

                scheduleReconnect(String(code || "close"), 20000);
            }
        });

        bindHandlers(sock);
        startTelegramOnce(sock);

        if (!(state.creds && state.creds.registered)) {
            startWaitLog();
            console.log(
                "⏳ No WA session — pair 2347077417996 from Telegram"
            );
        } else {
            console.log("📂 Using saved session in", AUTH_DIR);
        }
    } finally {
        global.__VENOM.waStarting = false;
    }
}

console.log("═══════════════════════════════════════");
console.log(" VENOM X boot");
console.log(" AUTH:", AUTH_DIR);
console.log(" NOTE: Telegram 409 = another process uses the same bot token");
console.log(" NOTE: 405 = stale WA version — using live fetchLatestWaWebVersion");
console.log("═══════════════════════════════════════");

startWhatsApp().catch(function (err) {
    console.error("FATAL:", err.message || err);
    scheduleReconnect("fatal", 15000);
});

process.on("unhandledRejection", function (err) {
    const msg = err && err.message ? err.message : String(err);
    if (/status code 403/.test(msg)) {
        console.log(
            "⛔ Outbound 403 (host blocked API). TikTok/etc may fail on this server."
        );
        return;
    }
    console.log("unhandledRejection:", msg);
});

process.on("uncaughtException", function (err) {
    console.log(
        "uncaughtException:",
        err && err.message ? err.message : err
    );
});
