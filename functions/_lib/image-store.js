import { readUpload } from "./upload.js";

const LIFETIME_SECONDS = 60 * 60;
const MAX_STORED_BYTES = 900_000_000;
const KEY_PREFIX = "image:";
const IMAGE_ID_LENGTH = 4;
const MAX_ID_ATTEMPTS = 32;
const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz012356789";
const IMAGE_PATH = /^\/([a-z0-9]{4}\.(jpg|png|gif|webp))$/;
const reservedImageKeys = new Map();
const CONTENT_TYPES = {
  jpg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};
const responseHeaders = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

export async function uploadImages({ request, env }) {
  const receivedAt = Date.now();
  if (request.method !== "POST") {
    return error("请使用 POST 上传图片。", 405, { Allow: "POST" });
  }
  const upload = await readUpload(request);
  if (upload.error) return error(upload.error.message, upload.error.status);

  const { images, size, multipart } = upload;
  const store = env.imgh;
  let files;
  let expiresAt;

  try {
    const storedImages = await listImages(store);
    const now = Date.now();
    for (const [key, reservedUntil] of reservedImageKeys) {
      if (reservedUntil <= now) reservedImageKeys.delete(key);
    }

    const storedKeys = new Set(storedImages.map(({ name }) => name));
    expiresAt = now + LIFETIME_SECONDS * 1000;
    const expiration = Math.ceil(expiresAt / 1000);
    files = images.map(({ extension, bytes }) => ({
      name: reserveImageName(extension, storedKeys, expiration * 1000),
      bytes,
    }));
    const batch = { receivedAt, batchId: files[0].name, order: 0 };
    const evictions = planEvictions(storedImages, batch, size, now);
    const writes = await Promise.allSettled(files.map(async ({ name, bytes }, order) => {
      await store.put(KEY_PREFIX + name, bytes, {
        expiration,
        metadata: { ...batch, order, size: bytes.byteLength, expiresAt },
      });
    }));

    try {
      const failed = writes.find(({ status }) => status === "rejected");
      if (failed) throw failed.reason;
      for (const { name } of evictions) await store.delete(name);
    } catch (cause) {
      const saved = files.filter((_, index) => writes[index].status === "fulfilled");
      const cleanup = await Promise.allSettled(saved.map(async ({ name }) => store.delete(KEY_PREFIX + name)));
      const failed = cleanup.find(({ status }) => status === "rejected");
      if (failed) console.error("KV upload cleanup failed", failed.reason);
      throw cause;
    }
  } catch (cause) {
    console.error("KV upload failed", cause);
    return error("暂时无法上传图片，请稍后再试。", 503);
  }

  const paths = files.map(({ name }) => `/${name}`);
  return Response.json(multipart ? { paths, expiresAt } : { path: paths[0], expiresAt }, {
    status: 201,
    headers: responseHeaders,
  });
}

export async function serveImage({ request, env }) {
  const image = IMAGE_PATH.exec(new URL(request.url).pathname);
  if (!image) return imageMessage(request, "图片不存在。", 404);
  const head = request.method === "HEAD";
  if (request.method !== "GET" && !head) {
    return error("请使用 GET 或 HEAD 访问图片。", 405, { Allow: "GET, HEAD" });
  }

  const [, name, extension] = image;
  try {
    const { value, metadata } = await env.imgh.getWithMetadata(KEY_PREFIX + name, "stream");
    const available = value && metadata && metadata.expiresAt > Date.now();
    if (value && (head || !available)) await value.cancel();
    if (!available) return imageMessage(request, "图片不存在、已过期或已被清理。", 404);

    return new Response(head ? null : value, {
      headers: {
        ...responseHeaders,
        "Content-Type": CONTENT_TYPES[extension],
        "Content-Length": String(metadata.size),
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch (cause) {
    console.error("KV image read failed", cause);
    return imageMessage(request, "暂时无法访问图片，请稍后再试。", 503);
  }
}

async function listImages(store) {
  const images = [];
  let cursor;
  do {
    const page = await store.list({ prefix: KEY_PREFIX, cursor });
    images.push(...page.keys);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return images;
}

function planEvictions(storedImages, batch, incomingSize, now) {
  const images = [];
  let total = incomingSize;
  for (const image of storedImages) {
    if (!image.metadata || image.metadata.expiresAt <= now) continue;
    total += image.metadata.size;
    images.push(image);
  }

  if (total <= MAX_STORED_BYTES) return [];
  images.sort((first, second) => compareUploads(first.metadata, second.metadata));

  const evictions = [];
  for (const image of images) {
    // A slower request may reach KV after a newer upload has already finished.
    if (compareUploads(image.metadata, batch) >= 0) break;
    evictions.push(image);
    total -= image.metadata.size;
    if (total <= MAX_STORED_BYTES) return evictions;
  }
  throw new Error("KV capacity changed during upload");
}

function compareUploads(first, second) {
  const time = first.receivedAt - second.receivedAt;
  if (time) return time;
  if (first.batchId !== second.batchId) return first.batchId < second.batchId ? -1 : 1;
  return first.order - second.order;
}

function reserveImageName(extension, storedKeys, reservedUntil) {
  for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt++) {
    const name = `${randomImageId()}.${extension}`;
    const key = KEY_PREFIX + name;
    if (storedKeys.has(key) || reservedImageKeys.has(key)) continue;
    // Overlapping uploads in this instance can have the same KV listing.
    reservedImageKeys.set(key, reservedUntil);
    return name;
  }
  throw new Error("Could not allocate an image name");
}

function randomImageId() {
  // Discard the remainder so every character has the same probability.
  const cutoff = 256 - 256 % ID_ALPHABET.length;
  let id = "";
  while (id.length < IMAGE_ID_LENGTH) {
    const bytes = crypto.getRandomValues(new Uint8Array(IMAGE_ID_LENGTH));
    for (const byte of bytes) {
      if (byte >= cutoff) continue;
      id += ID_ALPHABET[byte % ID_ALPHABET.length];
      if (id.length === IMAGE_ID_LENGTH) break;
    }
  }
  return id;
}

function error(message, status, headers) {
  return Response.json({ error: message }, {
    status,
    headers: { ...responseHeaders, ...headers },
  });
}

function imageMessage(request, message, status) {
  return new Response(request.method === "HEAD" ? null : message, {
    status,
    headers: { ...responseHeaders, "Content-Type": "text/plain; charset=utf-8" },
  });
}
