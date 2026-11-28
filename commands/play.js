"use strict";

/**
 * VENOM X — #play
 * Search → cover image + caption → audio
 * No Omegatech
 */

const axios = require("axios");
const yts = require("yt-search");
const { getSettings } = require("../lib/settingsCache");

let ytdl = null;
try {
    ytdl = require("@distube/ytdl-core");
} catch (e) {}

const PIPED = [
    "https://pipedapi.kavin.rocks",
    "https://pipedapi.adminforge.de",
    "https://api.piped.private.coffee"
];

function px() {
    try {
        return getSettings().prefix || "#";
    } catch (e) {
        return "#";
    }
}

function formatDur(sec) {
    sec = Math.floor(Number(sec) || 0);
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m + ":" + String(s).padStart(2, "0");
}

function pickVideoId(query) {
    const m = String(query || "").match(
        /(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|shorts\/|embed\/))([a-zA-Z0-9_-]{6,})/i
    );
    return m ? m[1] : null;
}

async function searchYt(query) {
    const r = await yts(query);
    const v = (r.videos || [])[0];
    if (!v) throw new Error("No results found.");
    return {
        id: v.videoId,
        title: v.title || "Unknown",
        artist: v.author?.name || "Unknown",
        url: v.url,
        duration: v.timestamp || formatDur(v.seconds),
        seconds: v.seconds || 0,
        views: v.views || 0,
        thumbnail:
            v.thumbnail ||
            v.image ||
            "https://i.ytimg.com/vi/" + v.videoId + "/hqdefault.jpg"
    };
}

async function getById(id) {
    const r = await yts({ videoId: id });
    if (!r || !r.title) throw new Error("Video not found.");
    return {
        id: id,
        title: r.title || "Unknown",
        artist: r.author?.name || "Unknown",
        url: "https://www.youtube.com/watch?v=" + id,
        duration: r.timestamp || formatDur(r.seconds),
        seconds: r.seconds || 0,
        views: r.views || 0,
        thumbnail:
            r.thumbnail ||
            "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg"
    };
}

async function downloadBuf(url, timeout) {
    const res = await axios.get(url, {
        responseType: "arraybuffer",
        timeout: timeout || 120000,
        maxContentLength: 40 * 1024 * 1024,
        headers: {
            "User-Agent":
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36"
        },
        validateStatus: function (s) {
            return s >= 200 && s < 400;
        }
    });
    return Buffer.from(res.data);
}

async function audioFromYtdl(videoUrl) {
    if (!ytdl) throw new Error("ytdl missing");
    const info = await ytdl.getInfo(videoUrl, {
        requestOptions: {
            headers: {
                "User-Agent":
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36"
            }
        }
    });
    const format = ytdl.chooseFormat(info.formats, {
        quality: "highestaudio",
        filter: "audioonly"
    });
    if (!format || !format.url) throw new Error("No audio format");
    return {
        url: format.url,
        mime: format.mimeType || "audio/webm",
        source: "ytdl"
    };
}

async function audioFromPiped(videoId) {
    let last = null;
    for (let i = 0; i < PIPED.length; i++) {
        try {
            const res = await axios.get(
                PIPED[i] + "/streams/" + videoId,
                {
                    timeout: 25000,
                    headers: { "User-Agent": "VENOM-X" }
                }
            );
            const streams = res.data?.audioStreams || [];
            if (!streams.length) throw new Error("no audioStreams");
            streams.sort(function (a, b) {
                return (b.bitrate || 0) - (a.bitrate || 0);
            });
            const best = streams[0];
            if (!best.url) throw new Error("no url");
            return {
                url: best.url,
                mime: best.mimeType || "audio/mp4",
                source: "piped:" + PIPED[i]
            };
        } catch (e) {
            last = e;
        }
    }
    throw last || new Error("Piped failed");
}

async function resolveAudio(meta) {
    const errors = [];
    try {
        return await audioFromYtdl(meta.url);
    } catch (e) {
        errors.push("ytdl: " + e.message);
    }
    try {
        return await audioFromPiped(meta.id);
    } catch (e) {
        errors.push("piped: " + e.message);
    }
    throw new Error(errors.join(" | "));
}

module.exports = {
    name: "play",
    aliases: ["song", "music", "ytplay"],

    run: async function ({ sock, from, args, reply, message }) {
        const q = (args || []).join(" ").trim();
        if (!q) {
            return reply(
`╭━━〔 🎵 VENOM X PLAY 〕━━⬣

Usage:
${px()}play <song name>
${px()}play <youtube link>

Example:
${px()}play Alone Marshmello

╰━━━━━━━━━━━━━━━━⬣`
            );
        }

        await reply("🔍 Searching…");

        try {
            let meta;
            const id = pickVideoId(q);
            if (id) meta = await getById(id);
            else meta = await searchYt(q);

            if (meta.seconds > 600) {
                return reply("❌ Track longer than 10 minutes is blocked.");
            }

            const caption =
`╭━━〔 🎵 VENOM X PLAY 〕━━⬣
┃
┃ 📀 *${meta.title}*
┃ 🎤 ${meta.artist}
┃ ⏱️ ${meta.duration}
┃ 🔗 ${meta.url}
┃
┃ ⏳ Sending audio…
╰━━━━━━━━━━━━━━━━⬣`;

            // 1) cover + caption
            try {
                const img = await downloadBuf(meta.thumbnail, 20000);
                await sock.sendMessage(
                    from,
                    { image: img, caption: caption },
                    { quoted: message }
                );
            } catch (e) {
                await reply(caption);
            }

            // 2) audio
            const audio = await resolveAudio(meta);
            const bin = await downloadBuf(audio.url, 120000);
            if (!bin.length || bin.length < 1000) {
                throw new Error("Empty audio download");
            }

            const isMp4 = /mp4|m4a/i.test(audio.mime || "");
            await sock.sendMessage(
                from,
                {
                    audio: bin,
                    mimetype: isMp4 ? "audio/mp4" : "audio/mpeg",
                    fileName: String(meta.title).slice(0, 60) + (isMp4 ? ".m4a" : ".mp3"),
                    ptt: false
                },
                { quoted: message }
            );
        } catch (err) {
            console.log("[PLAY ERROR]", err.message);
            return reply(
`╭━━〔 ❌ PLAY FAILED 〕━━⬣

${String(err.message || err).slice(0, 280)}

Try another title or link.

╰━━━━━━━━━━━━━━━━⬣`
            );
        }
    }
};
