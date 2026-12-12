import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";

const byteLimit = 8 * 1024 * 1024;
let busy = false;

export async function readScreenshot(req, binary) {
  const type = req.headers["content-type"];
  if (!["image/png", "image/jpeg"].includes(type)) throw new RangeError("Choose a PNG or JPEG screenshot.");
  try {
    await access(binary, constants.X_OK);
  } catch {
    throw new RangeError("Screenshot text recognition is unavailable here. Paste the text into case notes.");
  }

  if (busy) throw new RangeError("An image is already being read. Try again in a moment.");
  busy = true;
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > byteLimit) throw new RangeError("Choose a screenshot under 8 MB.");
      chunks.push(chunk);
    }
    const image = Buffer.concat(chunks);
    const png = image.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
    const jpeg = image.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"));
    if ((type === "image/png" && !png) || (type === "image/jpeg" && !jpeg)) {
      throw new RangeError("The file could not be read as a PNG or JPEG.");
    }

    const text = await new Promise((resolve, reject) => {
      const child = execFile(binary, [], { timeout: 15000, maxBuffer: 196608 }, (error, stdout) => {
        if (error) reject(new RangeError("Could not read this image. Try a sharper screenshot or paste the text."));
        else resolve(stdout.trim());
      });
      child.stdin.on("error", () => {});
      child.stdin.end(image);
    });
    if (!text) throw new RangeError("No readable text was found on this screenshot.");
    if (text.length > 12000) throw new RangeError("The screenshot contains more than 12,000 characters. Crop it to the relevant section.");
    return { text };
  } finally {
    busy = false;
  }
}
