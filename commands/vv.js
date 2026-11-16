"use strict";

/**
 * VENOM X — #vv
 * Unlock view-once using full WAMessage + Baileys downloadMediaMessage
 */

const {
    downloadContentFromMessage,
    downloadMediaMessage
} = require("@whiskeysockets/baileys");
const pino = require("pino");
const { getSettings } = require("../lib/settingsCache");

const logger = pino({ level: "silent" });

function px() {
    try {
        return getSettings().prefix || "#";
    } catch (e) {
        return "#";
    }
}

function getContextInfo(message) {
    const m = (message && message.message) || {};
    return (
        m.extendedTextMessage?.contextInfo ||
        m.imageMessage?.contextInfo ||
        m.videoMessage?.contextInfo ||
        m.audioMessage?.contextInfo ||
        m.documentMessage?.contextInfo ||
        m.stickerMessage?.contextInfo ||
        {}
    );
}

function unwrap(node) {
    let current = node;
    for (let i = 0; i < 12 && current; i++) {
        if (current.ephemeralMessage?.message) {
            current = current.ephemeralMessage.message;
            continue;
        }
        if (current.viewOnceMessage?.message) {
            current = current.viewOnceMessage.message;
            continue;
        }
        if (current.viewOnceMessageV2?.message) {
            current = current.viewOnceMessageV2.message;
            continue;
        }
        if (current.viewOnceMessageV2Extension?.message) {
            current = current.viewOnceMessageV2Extension.message;
            continue;
        }
        if (current.documentWithCaptionMessage?.message) {
            current = current.documentWithCaptionMessage.message;
            continue;
        }
        if (current.editedMessage?.message) {
            current = current.editedMessage.message;
            continue;
        }
        break;
    }
    return current || null;
}

function detectType(content) {
    if (!content) return null;
    if (content.imageMessage) return "image";
    if (content.videoMessage) return "video";
    if (content.audioMessage) return "audio";
    if (content.stickerMessage) return "sticker";
    if (content.documentMessage) return "document";
    return null;
}

function mediaOk(node) {
    if (!node) return false;
    const hasKey = !!(node.mediaKey && (Buffer.isBuffer(node.mediaKey) || node.mediaKey.length));
    const hasPath = !!(node.url || node.directPath);
    return hasKey && hasPath;
}

function fromCache(stanzaId) {
    if (!stanzaId || !global.completeMessageCache) return null;
    try {
        if (global.completeMessageCache.get) {
            if (global.completeMessageCache.has(stanzaId)) {
                return global.completeMessageCache.get(stanzaId);
            }
            for (const [k, v] of global.completeMessageCache.entries()) {
                if (!v) continue;
                if (String(k) === stanzaId || String(k).endsWith("|" + stanzaId)) return v;
                if (v.key && v.key.id === stanzaId) return v;
            }
        }
    } catch (e) {}
    return null;
}

async function loadFromStore(sock, remoteJid, id) {
    try {
        if (typeof sock.loadMessage === "function") {
            const m = await sock.loadMessage(remoteJid, id);
            if (m) return m;
        }
    } catch (e) {}
    try {
        if (sock.store && typeof sock.store.loadMessage === "function") {
            const m = await sock.store.loadMessage(remoteJid, id);
            if (m) return m;
        }
    } catch (e) {}
    return null;
}

function buildWaMessage(keyParts, contentMessage) {
    return {
        key: {
            remoteJid: keyParts.remoteJid,
            id: keyParts.id,
            fromMe: !!keyParts.fromMe,
            participant: keyParts.participant
        },
        message: contentMessage
    };
}

async function downloadFromWaMessage(sock, waMessage) {
    const buf = await downloadMediaMessage(
        waMessage,
        "buffer",
        {},
        {
            logger: logger,
            reuploadRequest: sock.updateMediaMessage
        }
    );
    if (!buf || !buf.length) throw new Error("empty buffer from downloadMediaMessage");
    return Buffer.from(buf);
}

async function downloadFromNode(mediaMessage, type) {
    const stream = await downloadContentFromMessage(mediaMessage, type);
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    const buf = Buffer.concat(chunks);
    if (!buf.length) throw new Error("empty stream");
    return buf;
}

module.exports = {
    name: "vv",
    aliases: ["viewonce", "view", "readvo"],

    run: async function ({ sock, from, message, reply, args }) {
        const debug = String((args && args[0]) || "").toLowerCase() === "debug";

        try {
            const ctx = getContextInfo(message);
            const stanzaId = ctx.stanzaId;
            const participant = ctx.participant;
            let quoted = ctx.quotedMessage || null;

            if (!quoted && !stanzaId) {
                return reply(
`╭━━〔 👁️ VENOM X VIEW ONCE 〕━━⬣

Reply to a *View Once* message:
${px()}vv

Debug:
${px()}vv debug

╰━━━━━━━━━━━━━━━━⬣`
                );
            }

            // 1) full original message from cache / store
            let full = fromCache(stanzaId);
            if (!full && stanzaId) {
                full = await loadFromStore(sock, from, stanzaId);
            }

            let contentNode = null;
            let source = "quote";

            if (full && full.message) {
                contentNode = unwrap(full.message);
                source = "cache/store";
            } else if (quoted) {
                contentNode = unwrap(quoted);
                source = "quote";
            }

            const type = detectType(contentNode);
            const mediaNode = type ? contentNode[type + "Message"] : null;

            if (debug) {
                return reply(
`╭━━〔 👁️ VV DEBUG 〕━━⬣
┃ stanzaId : ${stanzaId || "-"}
┃ participant : ${participant || "-"}
┃ source : ${source}
┃ type : ${type || "none"}
┃ mediaKey : ${mediaNode && mediaNode.mediaKey ? "yes" : "no"}
┃ url/path : ${mediaNode && (mediaNode.url || mediaNode.directPath) ? "yes" : "no"}
┃ mimetype : ${(mediaNode && mediaNode.mimetype) || "-"}
╰━━━━━━━━━━━━━━━━⬣`
                );
            }

            if (!type || !mediaNode) {
                return reply(
                    "❌ Could not read View Once.\n" +
                        "Reply to the VO itself (bot must have seen it live).\n" +
                        "Try: " +
                        px() +
                        "vv debug"
                );
            }

            if (!mediaOk(mediaNode) && source === "quote") {
                return reply(
                    "❌ Quote has no mediaKey/url.\n" +
                        "WhatsApp stripped the VO keys.\n" +
                        "Bot must cache the VO when it arrives.\n" +
                        "Ask to resend VO while bot is online, then " +
                        px() +
                        "vv quickly."
                );
            }

            let buffer = null;
            const errors = [];

            // Preferred: full WAMessage + downloadMediaMessage
            try {
                const wa =
                    full && full.message
                        ? full
                        : buildWaMessage(
                              {
                                  remoteJid: from,
                                  id: stanzaId,
                                  fromMe: false,
                                  participant: participant
                              },
                              // pass unwrapped media as top-level for downloadMediaMessage
                              { [type + "Message"]: mediaNode }
                          );

                // If full still has viewOnce wrapper, prefer unwrapped for assertMediaContent
                if (full && full.message) {
                    const un = unwrap(full.message);
                    if (un && detectType(un)) {
                        buffer = await downloadFromWaMessage(sock, {
                            key: full.key || {
                                remoteJid: from,
                                id: stanzaId,
                                fromMe: false,
                                participant: participant
                            },
                            message: un
                        });
                    }
                }

                if (!buffer) {
                    buffer = await downloadFromWaMessage(sock, wa);
                }
            } catch (e) {
                errors.push("downloadMediaMessage: " + e.message);
                console.log("[VV] downloadMediaMessage:", e.message);
            }

            // Fallback: raw node stream
            if (!buffer) {
                try {
                    buffer = await downloadFromNode(mediaNode, type);
                } catch (e) {
                    errors.push("stream: " + e.message);
                    console.log("[VV] stream:", e.message);
                }
            }

            if (!buffer || !buffer.length) {
                throw new Error(
                    errors.join(" | ") ||
                        "Could not download media (expired or already opened)."
                );
            }

            if (type === "image") {
                return sock.sendMessage(
                    from,
                    {
                        image: buffer,
                        caption: "👁️ View Once unlocked · VENOM X"
                    },
                    { quoted: message }
                );
            }

            if (type === "video") {
                return sock.sendMessage(
                    from,
                    {
                        video: buffer,
                        caption: "👁️ View Once unlocked · VENOM X"
                    },
                    { quoted: message }
                );
            }

            if (type === "audio") {
                return sock.sendMessage(
                    from,
                    {
                        audio: buffer,
                        mimetype: mediaNode.mimetype || "audio/ogg; codecs=opus",
                        ptt: !!mediaNode.ptt
                    },
                    { quoted: message }
                );
            }

            if (type === "sticker") {
                return sock.sendMessage(
                    from,
                    { sticker: buffer },
                    { quoted: message }
                );
            }

            if (type === "document") {
                return sock.sendMessage(
                    from,
                    {
                        document: buffer,
                        mimetype: mediaNode.mimetype || "application/octet-stream",
                        fileName: mediaNode.fileName || "venom-vv.bin",
                        caption: "👁️ View Once document unlocked"
                    },
                    { quoted: message }
                );
            }

            return reply("❌ Unsupported type.");
        } catch (error) {
            console.log("[VV ERROR]", error.message);
            return reply(
                "❌ Failed:\n" +
                    String(error.message || error).slice(0, 350) +
                    "\n\n" +
                    px() +
                    "vv debug"
            );
        }
    }
};
