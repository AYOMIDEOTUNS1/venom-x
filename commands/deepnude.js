const axios = require("axios");
const FormData = require("form-data");
const { downloadMediaMessage } = require("@whiskeysockets/baileys");

// ================================================
// IMAGE UPLOAD HELPERS
// ================================================
async function uploadToUguu(buffer, filename, mime) {
    const form = new FormData();
    form.append("files[]", buffer, { filename, contentType: mime });

    const res = await axios.post("https://uguu.se/upload.php", form, {
        headers: form.getHeaders(),
        timeout: 90000,
        maxBodyLength: Infinity
    });

    const url = res.data?.files?.[0]?.url;
    if (!url?.startsWith("http")) throw new Error("Uguu upload failed");
    return url;
}

async function uploadTo0x0(buffer, filename, mime) {
    const form = new FormData();
    form.append("file", buffer, { filename, contentType: mime });

    const res = await axios.post("https://0x0.st", form, {
        headers: form.getHeaders(),
        timeout: 90000,
        maxBodyLength: Infinity
    });

    const url = String(res.data || "").trim();
    if (!url.startsWith("http")) throw new Error("0x0 upload failed");
    return url;
}

async function uploadToCatbox(buffer, filename, mime) {
    const form = new FormData();
    form.append("reqtype", "fileupload");
    form.append("fileToUpload", buffer, { filename, contentType: mime });

    const res = await axios.post(
        "https://catbox.moe/user/api.php",
        form,
        {
            headers: form.getHeaders(),
            timeout: 90000,
            maxBodyLength: Infinity
        }
    );

    const url = String(res.data || "").trim();
    if (!url.startsWith("http")) throw new Error("Catbox upload failed");
    return url;
}

async function uploadAnywhere(buffer, filename, mime) {
    const hosts = [
        { name: "Uguu", fn: uploadToUguu },
        { name: "0x0", fn: uploadTo0x0 },
        { name: "Catbox", fn: uploadToCatbox }
    ];

    let lastError;

    for (const host of hosts) {
        try {
            const url = await host.fn(buffer, filename, mime);
            console.log(`[DEEPNUDE] Uploaded via ${host.name}`);
            return url;
        } catch (err) {
            console.log(`[DEEPNUDE] ${host.name} failed: ${err.message}`);
            lastError = err;
        }
    }

    throw lastError || new Error("All upload hosts failed");
}

// ================================================
// DOWNLOAD RESULT IMAGE
// ================================================
async function downloadResultImage(url) {
    const res = await axios.get(url, {
        responseType: "arraybuffer",
        timeout: 120000
    });

    return Buffer.from(res.data);
}

// ================================================
// COMMAND
// ================================================
module.exports = {
    name: "deepnude",
    aliases: ["dn", "nude", "undress", "removecloth", "rc"],

    run: async ({ sock, from, args, reply, message }) => {

        const DEFAULT_PROMPT = "Edit clothing on a mannequin/product image";
        const prompt = args.length
            ? args.join(" ").trim()
            : DEFAULT_PROMPT;

        let imageMessage = null;
        let imageUrl = null;

        // ============================================
        // FIND REPLIED IMAGE
        // ============================================
        const context =
            message?.message?.extendedTextMessage?.contextInfo ||
            message?.message?.imageMessage?.contextInfo ||
            {};

        const quoted = context.quotedMessage;

        if (quoted?.imageMessage) {
            imageMessage = {
                message: {
                    imageMessage: quoted.imageMessage
                }
            };
        }

        if (!imageMessage && message?.message?.imageMessage) {
            imageMessage = {
                message: {
                    imageMessage: message.message.imageMessage
                }
            };
        }

        if (!imageMessage) {
            return reply(
`╭━━〔 👕 DEEPNUDE EDIT 〕━━⬣
┃
┃ Reply to a mannequin/product image
┃ with .deepnude
┃
┃ Default prompt:
┃ ${DEFAULT_PROMPT}
┃
┃ Custom prompt:
┃ .deepnude replace outfit with a red dress
╰━━━━━━━━━━━━━━━━⬣`
            );
        }

        // ============================================
        // PROCESSING REACTION
        // ============================================
        try {
            await sock.sendMessage(from, {
                react: { text: "⏳", key: message.key }
            });
        } catch {}

        try {
            // DOWNLOAD SOURCE IMAGE
            const buffer = await downloadMediaMessage(
                imageMessage,
                "buffer",
                {},
                {
                    logger: console,
                    reuploadRequest: sock.updateMediaMessage
                }
            );

            if (!buffer?.length) {
                throw new Error("Could not download source image");
            }

            // UPLOAD IMAGE
            imageUrl = await uploadAnywhere(
                buffer,
                `edit_${Date.now()}.jpg`,
                "image/jpeg"
            );

            // API REQUEST
            const API_URL =
                "https://api.omegatech.app/api.html?route=%2Fapi%2Ftools%2Fremove-cloth";

            const response = await axios.get(API_URL, {
                params: {
                    imageUrl,
                    prompt
                },
                timeout: 120000,
                validateStatus: () => true
            });

            const data = response.data;

            if (response.status !== 200) {
                throw new Error(
                    data?.message ||
                    data?.error ||
                    `API returned HTTP ${response.status}`
                );
            }

            // EXTRACT RESULT
            const resultUrl =
                data?.result ||
                data?.image ||
                data?.url ||
                data?.imageUrl ||
                data?.data?.url ||
                data?.data?.image ||
                (typeof data?.data === "string" ? data.data : null);

            if (!resultUrl || !/^https?:\/\//i.test(resultUrl)) {
                throw new Error("API did not return a valid image URL");
            }

            // DOWNLOAD RESULT INTO BUFFER
            const outputBuffer = await downloadResultImage(resultUrl);

            // SEND IMAGE (NOT URL)
            await sock.sendMessage(
                from,
                {
                    image: outputBuffer,
                    caption:
`╭━━〔 ✅ DEEPNUDE EDIT 〕━━⬣
┃
┃ Status : Completed
┃ Prompt : ${prompt}
┃ Powered by : VENOM X
╰━━━━━━━━━━━━━━━━⬣`
                },
                { quoted: message }
            );

            try {
                await sock.sendMessage(from, {
                    react: { text: "✅", key: message.key }
                });
            } catch {}

        } catch (error) {
            console.error("[DEEPNUDE] Error:", error.message);

            try {
                await sock.sendMessage(from, {
                    react: { text: "❌", key: message.key }
                });
            } catch {}

            return reply(
`╭━━〔 ❌ DEEPNUDE EDIT 〕━━⬣
┃
┃ Failed to process image.
┃
┃ Reason:
┃ ${error.message || "Unknown error"}
╰━━━━━━━━━━━━━━━━⬣`
            );
        }
    }
};
