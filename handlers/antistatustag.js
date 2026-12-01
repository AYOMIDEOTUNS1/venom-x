"use strict";

const fs = require("fs");
const path = require("path");

const dbFile = path.join(__dirname, "..", "database", "antistatustag.json");
const warnFile = path.join(__dirname, "..", "database", "antistatustag_warns.json");
const MAX = 3;

function loadJSON(file) {
    try {
        if (!fs.existsSync(file)) return {};
        const raw = fs.readFileSync(file, "utf8");
        return raw.trim() ? JSON.parse(raw) : {};
    } catch {
        return {};
    }
}

function saveJSON(file, data) {
    try {
        const dir = path.dirname(file);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file, JSON.stringify(data, null, 2));
    } catch (e) {
        console.log("⚠️ Database save error:", e.message);
    }
}

function getSettings(value) {
    // Backward compatibility with the old boolean database.
    if (typeof value === "boolean") {
        return {
            mentions: value,
            shares: value
        };
    }

    return {
        mentions: !!(value && value.mentions),
        shares: !!(value && value.shares)
    };
}

function unwrapMessage(message) {
    let current = message;
    let depth = 0;

    while (current && depth < 10) {
        depth++;

        if (current.ephemeralMessage) {
            current = current.ephemeralMessage.message;
            continue;
        }

        if (current.viewOnceMessage) {
            current = current.viewOnceMessage.message;
            continue;
        }

        if (current.viewOnceMessageV2) {
            current = current.viewOnceMessageV2.message;
            continue;
        }

        if (current.viewOnceMessageV2Extension) {
            current = current.viewOnceMessageV2Extension.message;
            continue;
        }

        if (current.documentWithCaptionMessage) {
            current = current.documentWithCaptionMessage.message;
            continue;
        }

        if (current.editedMessage) {
            current = current.editedMessage.message;
            continue;
        }

        break;
    }

    return current || {};
}

function isStatusMention(msg) {
    try {
        const m = unwrapMessage(msg.message);

        if (m.groupStatusMentionMessage) return true;
        if (m.statusMentionMessage) return true;

        const ctx =
            (m.extendedTextMessage && m.extendedTextMessage.contextInfo) ||
            (m.imageMessage && m.imageMessage.contextInfo) ||
            (m.videoMessage && m.videoMessage.contextInfo) ||
            (m.documentMessage && m.documentMessage.contextInfo) ||
            (m.audioMessage && m.audioMessage.contextInfo) ||
            (m.stickerMessage && m.stickerMessage.contextInfo) ||
            {};

        return (
            ctx.remoteJid === "status@broadcast" ||
            ctx.entryPointConversionSource === "status_reply"
        );
    } catch {
        return false;
    }
}

function isGroupStatusShare(msg) {
    try {
        const m = unwrapMessage(msg.message);

        return !!(
            m.groupStatusMessage ||
            m.groupStatusMessageV2
        );
    } catch {
        return false;
    }
}

async function isAdmin(sock, groupJid, userJid) {
    try {
        const meta = await sock.groupMetadata(groupJid);

        const hit = (meta.participants || []).find(function (x) {
            const id = x.id || x.jid;

            if (!id || !userJid) return false;
            if (id === userJid) return true;

            return String(id).split("@")[0] ===
                String(userJid).split("@")[0];
        });

        return !!(
            hit &&
            (hit.admin === "admin" || hit.admin === "superadmin")
        );
    } catch {
        return false;
    }
}

module.exports = function (sock) {
    if (!sock || !sock.ev) {
        console.log("⚠️ antistatustag: invalid sock");
        return;
    }

    console.log("✅ Anti Status Mention + Group Status Share loaded");

    sock.ev.on("messages.upsert", async function (chatUpdate) {
        try {
            const messages = chatUpdate && chatUpdate.messages;
            if (!messages || !messages.length) return;

            for (const msg of messages) {
                if (!msg || !msg.key || !msg.message) continue;
                if (msg.key.fromMe) continue;

                const from = msg.key.remoteJid;

                if (!from || !String(from).endsWith("@g.us")) {
                    continue;
                }

                const db = loadJSON(dbFile);
                const settings = getSettings(db[from]);

                const mention = settings.mentions && isStatusMention(msg);
                const share = settings.shares && isGroupStatusShare(msg);

                if (!mention && !share) continue;

                const sender = msg.key.participant || msg.participant;
                if (!sender) continue;

                // Admin exemption
                if (await isAdmin(sock, from, sender)) continue;

                const violationType = share
                    ? "Group Status Share"
                    : "Status Mention";

                let deleted = false;

                try {
                    await sock.sendMessage(from, {
                        delete: msg.key
                    });
                    deleted = true;
                } catch (e) {
                    console.log("⚠️ Status deletion failed:", e.message);
                }

                // Existing warning system
                const warns = loadJSON(warnFile);

                if (!warns[from]) warns[from] = {};

                const key = String(sender);
                warns[from][key] = (Number(warns[from][key]) || 0) + 1;

                const count = warns[from][key];
                saveJSON(warnFile, warns);

                const mentionName = String(sender).split("@")[0];

                if (count >= MAX) {
                    try {
                        await sock.groupParticipantsUpdate(
                            from,
                            [sender],
                            "remove"
                        );

                        warns[from][key] = 0;
                        saveJSON(warnFile, warns);

                        await sock.sendMessage(from, {
                            text:
"╭━━〔 🚨 ANTI STATUS 〕━━⬣\n" +
"┃ @" + mentionName + "\n" +
"┃ Violation: " + violationType + "\n" +
"┃ Warns: " + MAX + "/" + MAX + "\n" +
"┃ 🥾 Removed\n" +
"╰━━━━━━━━━━━━━━━━⬣",
                            mentions: [sender]
                        });
                    } catch (e) {
                        await sock.sendMessage(from, {
                            text:
"╭━━〔 🚨 ANTI STATUS 〕━━⬣\n" +
"┃ @" + mentionName + "\n" +
"┃ Violation: " + violationType + "\n" +
"┃ Maximum warnings reached\n" +
"┃ ❌ Removal failed\n" +
"┃ Bot needs admin permission\n" +
"╰━━━━━━━━━━━━━━━━⬣",
                            mentions: [sender]
                        });
                    }

                    continue;
                }

                await sock.sendMessage(from, {
                    text:
"╭━━〔 🛡️ ANTI STATUS 〕━━⬣\n" +
"┃ @" + mentionName + "\n" +
"┃ Type: " + violationType + "\n" +
"┃ " + (deleted ? "🗑️ Deleted" : "⚠️ Delete failed") + "\n" +
"┃ Warn: " + count + "/" + MAX + "\n" +
"╰━━━━━━━━━━━━━━━━⬣",
                    mentions: [sender]
                });
            }
        } catch (err) {
            console.log(
                "ANTISTATUSTAG ERROR:",
                err && err.message ? err.message : err
            );
        }
    });
};
