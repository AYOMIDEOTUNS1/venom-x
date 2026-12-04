"use strict";

/**
 * VENOM X — single entry (Botkeep / Pterodactyl / Render)
 *
 * Features:
 * - Live WhatsApp Web version detection
 * - 405 client_too_old fix
 * - Baileys repository version fallback
 * - Persistent authentication
 * - Browsers.macOS Chrome pairing
 * - One Telegram / one WhatsApp start
 * - Reconnection on 405 / 408 / 428 / 515
 * - HTTP health endpoint
 */

require("dotenv").config();

const fs = require("fs");
const path = require("path");
const http = require("http");
const pino = require("pino");

const PORT = process.env.PORT || 3000;
const logger = pino({
    level: process.env.LOG_LEVEL || "silent"
});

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

/* =========================
   AUTH DIRECTORY
========================= */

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

    const fallback = path.join(
        process.cwd(),
        "auth_info_baileys"
    );

    fs.mkdirSync(fallback, { recursive: true });

    return fallback;
}

const AUTH_DIR = process.env.AUTH_DIR || "/home/container/auth_info_baileys";

console.log("📁 AUTH_DIR =", AUTH_DIR);

/* =========================
   HTTP SERVER
========================= */

http.createServer(function (req, res) {
    res.writeHead(200, {
        "Content-Type": "text/plain"
    });

    res.end("VENOM X online\n");
}).listen(PORT, function () {
    console.log("🌐 HTTP on port " + PORT);
});

/* =========================
   AUTH CHECK
========================= */

function hasCreds() {
    try {
        return fs.existsSync(
            path.join(AUTH_DIR, "creds.json")
        );
    } catch (e) {
        return false;
    }
}

/* =========================
   LOAD BAILEYS
========================= */

async function loadBaileys() {
    if (global.__VENOM.baileys) {
        return global.__VENOM.baileys;
    }

    global.__VENOM.baileys =
        await import("@whiskeysockets/baileys");

    return global.__VENOM.baileys;
}

/* =========================
   LIVE WHATSAPP VERSION
========================= */

async function resolveWaVersion(B) {
    // 1. LIVE WHATSAPP WEB VERSION
    if (
        typeof B.fetchLatestWaWebVersion === "function"
    ) {
        try {
            const web = await B.fetchLatestWaWebVersion();

            if (web && web.version) {
                console.log(
                    "📲 Live WhatsApp Web:",
                    web.version.join("."),
                    "isLatest:",
                    web.isLatest
                );

                if (web.isLatest) {
                    return web.version;
                }

                console.log(
                    "⚠️ Live version not marked latest; checking repository"
                );
            }
        } catch (err) {
            console.log(
                "⚠️ Live version fetch failed:",
                err.message
            );
        }
    }

    // 2. BAILEYS REPOSITORY VERSION
    if (
        typeof B.fetchLatestBaileysVersion === "function"
    ) {
        try {
            const repo =
                await B.fetchLatestBaileysVersion();

            if (repo && repo.version) {
                console.log(
                    "📦 Baileys repository version:",
                    repo.version.join("."),
                    "isLatest:",
                    repo.isLatest
                );

                return repo.version;
            }
        } catch (err) {
            console.log(
                "⚠️ Baileys version fetch failed:",
                err.message
            );
        }
    }

    // 3. FALLBACK
    const fallback = [2, 3000, 1015901307];

    console.log(
        "⚠️ Using fallback WhatsApp version:",
        fallback.join(".")
    );

    return fallback;
}

/* =========================
   RECONNECT
========================= */

function scheduleReconnect(reason, ms) {
    if (global.__VENOM.reconnectTimer) {
        return;
    }

    const delay = ms || 20000;

    console.log(
        "🔄 Reconnect in " +
        Math.round(delay / 1000) +
        "s (" +
        reason +
        ")"
    );

    global.__VENOM.reconnectTimer = setTimeout(
        function () {
            global.__VENOM.reconnectTimer = null;

            startWhatsApp().catch(function (err) {
                console.log(
                    "Reconnect failed:",
                    err.message
                );

                scheduleReconnect(
                    "error",
                    30000
                );
            });
        },
        delay
    );
}

/* =========================
   WAIT LOG
========================= */

function startWaitLog() {
    if (global.__VENOM.waitTimer) {
        return;
    }

    global.__VENOM.waitTimer = setInterval(
        function () {
            console.log(
                "⏳ WA waiting — pair 2347077417996 from Telegram (no QR)"
            );
        },
        60000
    );
}

function stopWaitLog() {
    if (global.__VENOM.waitTimer) {
        clearInterval(global.__VENOM.waitTimer);
        global.__VENOM.waitTimer = null;
    }
}

/* =========================
   HANDLERS
========================= */

function bindHandlers(sock) {
    try {
        require("./handlers/messages")(sock);
    } catch (e) {
        console.log(
            "⚠️ messages:",
            e.message
        );
    }

    [
        "./handlers/antilink",
        "./handlers/antistatustag"
    ].forEach(function (p) {
        try {
            const h = require(p);

            if (typeof h === "function") {
                h(sock);
            }
        } catch (e) {
            console.log(
                "⚠️ Handler:",
                p,
                e.message
            );
        }
    });
}

/* =========================
   TELEGRAM
========================= */

function startTelegramOnce(sock) {
    if (global.__VENOM.tgStarted) {
        console.log(
            "📲 Telegram already running — skip"
        );

        return;
    }

    try {
        const tg = require("./telegram/bot");

        if (
            typeof tg.startTelegramBot === "function"
        ) {
            tg.startTelegramBot(sock);

            global.__VENOM.tgStarted = true;

            console.log(
                "📱 Telegram started (single instance)"
            );
        } else if (
            typeof tg.start === "function"
        ) {
            tg.start(sock);

            global.__VENOM.tgStarted = true;

            console.log(
                "📱 Telegram started (single instance)"
            );
        } else {
            console.log(
                "⚠️ telegram/bot has no start export"
            );
        }
    } catch (e) {
        console.log(
            "⚠️ Telegram:",
            e.message
        );
    }
}

/* =========================
   WHATSAPP START
========================= */

async function startWhatsApp() {
    if (global.__VENOM.waStarting) {
        return;
    }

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

        const {
            state,
            saveCreds
        } = await useMultiFileAuthState(AUTH_DIR);

        // LIVE VERSION FIX
        const version = await resolveWaVersion(B);

        const browser =
            Browsers &&
            typeof Browsers.macOS === "function"
                ? Browsers.macOS("Chrome")
                : ["Mac OS", "Chrome", "120.0.0"];

        const sock = makeWASocket({
            version: version,

            logger: logger,

            printQRInTerminal: false,

            auth: {
                creds: state.creds,

                keys: makeCacheableSignalKeyStore(
                    state.keys,
                    logger
                )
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

        sock.ev.on(
            "creds.update",
            saveCreds
        );

        /* =========================
           CONNECTION EVENTS
        ========================= */

        sock.ev.on(
            "connection.update",
            function (update) {
                const {
                    connection,
                    lastDisconnect
                } = update;

                if (connection === "open") {
                    stopWaitLog();

                    console.log(
                        "✅ WhatsApp connected"
                    );

                    return;
                }

                if (connection === "close") {
                    const code =
                        lastDisconnect &&
                        lastDisconnect.error &&
                        lastDisconnect.error.output &&
                        lastDisconnect.error.output.statusCode;

                    console.log(
                        "❌ WhatsApp closed. code:",
                        code
                    );

                    // LOGGED OUT
                    if (
                        code === DisconnectReason.loggedOut ||
                        code === 401
                    ) {
                        console.log(
                            "🚪 Logged out (401). Delete auth folder + pair again from Telegram."
                        );

                        stopWaitLog();
                        startWaitLog();

                        return;
                    }

                    // 405 CLIENT TOO OLD
                    if (code === 405) {
                        console.log(
                            "⚠️ 405 client_too_old — refreshing WhatsApp Web version"
                        );

                        global.__VENOM.baileys = null;

                        scheduleReconnect(
                            "405 version refresh",
                            60000
                        );

                        return;
                    }

                    // 515 RESTART REQUIRED
                    if (code === 515) {
                        scheduleReconnect(
                            "515",
                            5000
                        );

                        return;
                    }

                    // TIMEOUTS
                    if (
                        code === 408 ||
                        code === 428
                    ) {
                        scheduleReconnect(
                            String(code),
                            20000
                        );

                        return;
                    }

                    // OTHER DISCONNECTS
                    scheduleReconnect(
                        String(code || "close"),
                        20000
                    );
                }
            }
        );

        /* =========================
           LOAD HANDLERS
        ========================= */

        bindHandlers(sock);

        startTelegramOnce(sock);

        /* =========================
           SESSION STATUS
        ========================= */

        if (
            !(state.creds && state.creds.registered)
        ) {
            startWaitLog();

            console.log(
                "⏳ No WA session — pair 2347077417996 from Telegram"
            );
        } else {
            console.log(
                "📂 Using saved session in",
                AUTH_DIR
            );
        }
    } finally {
        global.__VENOM.waStarting = false;
    }
}

/* =========================
   BOOT
========================= */

console.log(
    "═══════════════════════════════════════"
);

console.log(" VENOM X boot");

console.log(" AUTH:", AUTH_DIR);

console.log(
    " NOTE: Telegram 409 = another process uses the same bot token"
);

console.log(
    " NOTE: 405 = refreshing live WhatsApp Web version"
);

console.log(
    "═══════════════════════════════════════"
);

startWhatsApp().catch(function (err) {
    console.error(
        "FATAL:",
        err.message || err
    );

    scheduleReconnect(
        "fatal",
        15000
    );
});

/* =========================
   ERROR HANDLING
========================= */

process.on(
    "unhandledRejection",
    function (err) {
        const msg =
            err && err.message
                ? err.message
                : String(err);

        if (/status code 403/.test(msg)) {
            console.log(
                "⛔ Outbound 403 (host blocked API). TikTok/etc may fail on this server."
            );

            return;
        }

        console.log(
            "unhandledRejection:",
            msg
        );
    }
);

process.on(
    "uncaughtException",
    function (err) {
        console.log(
            "uncaughtException:",
            err && err.message
                ? err.message
                : err
        );
    }
);
