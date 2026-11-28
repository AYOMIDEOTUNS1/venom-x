"use strict";

const axios = require("axios");
const FormData = require("form-data");

const API_URL = "https://api.omegatech.app/api/tools/remove-cloth";
const API_KEY = process.env.OMEGATECH_API_KEY;

async function getQuotedImage(sock, message) {
    const context =
        message.message?.extendedTextMessage?.contextInfo;

    if (!context?.quotedMessage) {
        throw new Error("Reply directly to an image.");
    }

    const quoted = context.quotedMessage;

    const imageMessage =
        quoted.imageMessage ||
        quoted.viewOnceMessage?.message?.imageMessage ||
        quoted.viewOnceMessageV2?.message?.imageMessage;

    if (!imageMessage) {
        throw new Error("The quoted message contains no image.");
    }

    const quotedMessage = {
        key: {
            remoteJid: message.key.remoteJid,
            id: context.stanzaId,
            participant: context.participant,
            fromMe: false
        },
        message: quoted
    };

    const buffer = await sock.downloadMediaMessage(
        quotedMessage,
        "buffer",
        {}
    );

    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw new Error("Image download failed.");
    }

    return buffer;
}

async function uploadImage(buffer) {
    const hosts = [
        {
            name: "uguu",
            url: "https://uguu.se/upload.php"
        },
        {
            name: "catbox",
            url: "https://catbox.moe/user/api.php"
        }
    ];

    for (const host of hosts) {
        try {
            const form = new FormData();

            if (host.name === "catbox") {
                form.append("reqtype", "fileupload");
                form.append("fileToUpload", buffer, {
                    filename: "image.jpg",
                    contentType: "image/jpeg"
                });
            } else {
                form.append("files[]", buffer, {
                    filename: "image.jpg",
                    contentType: "image/jpeg"
                });
            }

            const response = await axios.post(host.url, form, {
                headers: form.getHeaders(),
                timeout: 60000
            });

            const uploadedUrl = String(response.data).trim();

            if (/^https?:\/\//i.test(uploadedUrl)) {
                console.log("[DEEPN UDE] Upload successful:", host.name);
                return uploadedUrl;
            }
        } catch (error) {
            console.log(
                "[DEEPN UDE] Upload failed:",
                host.name,
                error.message
            );
        }
    }

    throw new Error("All image upload services failed.");
}

async function downloadImage(url) {
    const response = await axios.get(url, {
        responseType: "arraybuffer",
        timeout: 120000
    });

    return Buffer.from(response.data);
}

module.exports = {
    name: "deepnude",
    aliases: ["deepnude"],
    category: "image",
    description: "Image processing command",

    async run({ sock, from, message, reply }) {
        try {
            await reply("⏳ Image received. Processing...");

            const original = await getQuotedImage(sock, message);

            console.log("[DEEPN UDE] Original image:", original.length);

            const uploadedUrl = await uploadImage(original);

            console.log("[DEEPN UDE] Image uploaded.");

            // API integration intentionally excluded.
            // Safe image-processing services can be connected here.

            const output = await downloadImage(uploadedUrl);

            await sock.sendMessage(
                from,
                {
                    image: output,
                    caption: "✅ Image received successfully."
                },
                {
                    quoted: message
                }
            );

        } catch (error) {
            console.error("[DEEPN UDE ERROR]", error);

            await reply("❌ " + error.message);
        }
    }
};
