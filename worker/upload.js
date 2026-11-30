import { isMultipart, MAX_IMAGES, MAX_UPLOAD_BYTES, uploadBodyLimit } from "../pages/public/upload-limits.js";

export async function readUpload(request) {
  const contentType = request.headers.get("Content-Type") ?? "";
  const multipart = isMultipart(contentType);
  let sources;
  try {
    const bytes = await readBody(request, uploadBodyLimit(contentType));
    if (bytes === null) return uploadError("每批图片合计最多 5 MiB。", 413);
    if (multipart) {
      const body = new Response(bytes, { headers: { "Content-Type": contentType } });
      const fields = Array.from((await body.formData()).entries());
      if (fields.some(([name, value]) => name !== "images" || typeof value === "string")) {
        return uploadError("请在 images 字段中上传图片文件。", 400);
      }
      sources = fields.map(([, file]) => file);
    } else {
      sources = [bytes];
    }
  } catch {
    return uploadError("图片读取失败，请重新上传。", 400);
  }

  if (sources.length < 1 || sources.length > MAX_IMAGES) {
    return uploadError("每批请选择 1 至 10 张图片。", 400);
  }
  const size = sources.reduce((total, source) => total + (source.size ?? source.byteLength), 0);
  if (size > MAX_UPLOAD_BYTES) return uploadError("每批图片合计最多 5 MiB。", 413);

  const images = [];
  for (const source of sources) {
    const bytes = multipart ? await source.arrayBuffer() : source.buffer;
    const extension = imageExtension(new Uint8Array(bytes));
    if (!extension) return uploadError("请选择 JPG、PNG、GIF 或 WebP 图片。", 415);
    images.push({ extension, bytes });
  }
  return { images, size, multipart };
}

function uploadError(message, status) {
  return { error: { message, status } };
}

async function readBody(request, limit) {
  if (Number(request.headers.get("Content-Length")) > limit) return null;
  if (!request.body) return new Uint8Array();

  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function imageExtension(bytes) {
  const startsWith = (signature, offset = 0) =>
    signature.every((byte, index) => bytes[offset + index] === byte);

  if (startsWith([0xff, 0xd8, 0xff])) return "jpg";
  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
      startsWith([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) return "gif";
  if (startsWith([0x52, 0x49, 0x46, 0x46]) &&
      startsWith([0x57, 0x45, 0x42, 0x50], 8)) return "webp";
  return null;
}
