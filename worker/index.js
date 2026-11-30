import { DurableObject } from "cloudflare:workers";

import { readUpload } from "./upload.js";

const LIFETIME_MS = 60 * 60 * 1000;
const IMAGE_ID_LENGTH = 16;
const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const IMAGE_PATH = /^\/i\/([a-z0-9]{16}|[0-9a-f]{32})\.(jpg|png|gif|webp)$/;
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

export default {
  fetch() {
    return new Response(null, { status: 404 });
  },
};

export class ImageStore extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.capacity = Number(env.MAX_STORED_BYTES);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS images (
        sequence INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        extension TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        size INTEGER NOT NULL,
        body BLOB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS images_expiry ON images (expires_at);
      CREATE TABLE IF NOT EXISTS storage_usage (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        bytes INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO storage_usage (id, bytes) VALUES (1, 0);
      CREATE TRIGGER IF NOT EXISTS images_inserted AFTER INSERT ON images
        BEGIN UPDATE storage_usage SET bytes = bytes + NEW.size WHERE id = 1; END;
      CREATE TRIGGER IF NOT EXISTS images_deleted AFTER DELETE ON images
        BEGIN UPDATE storage_usage SET bytes = bytes - OLD.size WHERE id = 1; END;
    `);
  }

  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/images") {
      if (request.method !== "POST") {
        return error("请使用 POST 上传图片。", 405, { Allow: "POST" });
      }
      return this.upload(request);
    }

    const image = IMAGE_PATH.exec(pathname);
    if (!image) return imageMessage(request, "图片不存在。", 404);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return error("请使用 GET 或 HEAD 访问图片。", 405, { Allow: "GET, HEAD" });
    }
    return this.serveImage(request, image[1], image[2]);
  }

  async upload(request) {
    const upload = await readUpload(request);
    if (upload.error) return error(upload.error.message, upload.error.status);
    const { images, size, multipart } = upload;
    if (size > this.capacity) return error("这批图片超过图床总容量。", 413);

    const expiresAt = await this.ctx.blockConcurrencyWhile(async () => {
      const now = Date.now();
      const expiry = now + LIFETIME_MS;
      const scheduled = await this.ctx.storage.getAlarm();
      if (scheduled === null) await this.ctx.storage.setAlarm(expiry);

      this.ctx.storage.transactionSync(() => {
        this.sql.exec("DELETE FROM images WHERE expires_at <= ?", now);
        let remaining = this.sql.exec("SELECT bytes FROM storage_usage WHERE id = 1").one().bytes;
        while (remaining + size > this.capacity) {
          const oldest = this.sql.exec("SELECT sequence, size FROM images ORDER BY sequence LIMIT 1").one();
          this.sql.exec("DELETE FROM images WHERE sequence = ?", oldest.sequence);
          remaining -= oldest.size;
        }
        for (const image of images) {
          const { extension, bytes } = image;
          let id;
          do {
            id = randomImageId();
          } while (this.sql.exec("SELECT 1 FROM images WHERE id = ?", id).toArray().length);
          this.sql.exec(
            "INSERT INTO images (id, extension, expires_at, size, body) VALUES (?, ?, ?, ?, ?)",
            id, extension, expiry, bytes.byteLength, bytes,
          );
          image.id = id;
        }
      });

      return expiry;
    });

    const paths = images.map(({ id, extension }) => `/i/${id}.${extension}`);
    return Response.json(multipart ? { paths, expiresAt } : { path: paths[0], expiresAt }, {
      status: 201,
      headers: responseHeaders,
    });
  }

  serveImage(request, id, extension) {
    const head = request.method === "HEAD";
    const columns = head ? "size" : "size, body";
    const image = this.sql.exec(
      `SELECT ${columns} FROM images WHERE id = ? AND extension = ? AND expires_at > ?`,
      id, extension, Date.now(),
    ).toArray()[0];

    if (!image) return imageMessage(request, "图片不存在、已过期或已被清理。", 404);

    return new Response(head ? null : image.body, {
      headers: {
        ...responseHeaders,
        "Content-Type": CONTENT_TYPES[extension],
        "Content-Length": String(image.size),
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  }

  async alarm() {
    await this.ctx.blockConcurrencyWhile(async () => {
      this.sql.exec("DELETE FROM images WHERE expires_at <= ?", Date.now());
      const next = this.sql.exec("SELECT MIN(expires_at) AS expiry FROM images").one().expiry;
      if (next !== null) await this.ctx.storage.setAlarm(next);
    });
  }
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
