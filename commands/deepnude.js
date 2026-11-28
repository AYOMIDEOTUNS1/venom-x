const axios = require("axios");
const FormData = require("form-data");

const API_URL = "https://api.omegatech.app/api/tools/remove-cloth";
const API_KEY = process.env.OMEGATECH_API_KEY;

async function uploadImage(buffer) {
    const form = new FormData();
    form.append("files[]", buffer, {
        filename: "image.jpg",
        contentType: "image/jpeg"
    });

    const hosts = [
        "https://uguu.se/upload.php",
        "https://catbox.moe/user/api.php"
    ];

    for (const host of hosts) {
        try {
            const response = await axios.post(host, form, {
                headers: form.getHeaders(),
                timeout: 60000
            });

            const url = String(response.data).trim();
            if (url.startsWith("http")) return url;
        } catch (e) {
            console.log("Upload failed:", host);
        }
    }

    throw new Error("Image upload failed.");
}

async function downloadImage(sock, message) {
    const context =
        message.message?.extendedTextMessage?.contextInfo;

    if (!context?.quotedMessage) {
        throw new Error("Reply to an image first.");
    }

    const quoted = context.quotedMessage;
    const image =
        quoted.imageMessage ||
        quoted.viewOnceMessage?.message?.imageMessage ||
        quoted.viewOnceMessageV2?.message?.imageMessage;

    if (!image) throw new Error("Quoted message isn't an image.");

    const downloadMessage = {
        key: {
            remoteJid: message.key.remoteJid,
            id: context.stanzaId,
            participant: context.participant
        },
        message: quoted
    };

    const buffer = await sock.downloadMediaMessage(
        downloadMessage,
        "buffer",
        {}
    );

    if (!buffer) throw new Error("Image download failed.");
    return buffer;
}

async function processImage(imageUrl) {
    const response = await axios.post(
        API_URL,
        { imageUrl },
        {
            headers: {
                "Content-Type": "application/json",
                ...(API_KEY
                    ? { Authorization: `Bearer ${API_KEY}` }
                    : {})
            },
            timeout: 120000
        }
    );

    const data = response.data;

    return (
        data.result ||
        data.image ||
        data.imageUrl ||
        data.url ||
        data.output
    );
}

async function downloadResult(url) {
    const response = await axios.get(url, {
        responseType: "arraybuffer",
        timeout: 120000
    });

    return Buffer.from(response.data);
}

module.exports = {
    name: "deepnude",
    alias: ["deepnude"],
    category: "image",

    async execute(sock, message) {
        const jid = message.key.remoteJid;

        try {
            await sock.sendMessage(jid, {
                text: "⏳ Processing image..."
            });

            const original = await downloadImage(sock, message);
            const uploadedUrl = await uploadImage(original);
            const resultUrl = await processImage(uploadedUrl);

            if (!resultUrl) {
                throw new Error("API returned no image.");
            }

            const resultBuffer = await downloadResult(resultUrl);

            await sock.sendMessage(jid, {
                image: resultBuffer,
                caption: "✅ Processing complete."
            }, {
                quoted: message
            });

        } catch (error) {
            console.error("[DEEPN UDE]", error);

            await sock.sendMessage(jid, {
                text: "❌ " + error.message
            }, {
                quoted: message
            });
        }
    }
};
