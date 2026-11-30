import { uploadBodyLimit } from "../public/upload-limits.js";

export async function forwardToImageStore({ request, env }) {
  const limit = uploadBodyLimit(request.headers.get("Content-Type") ?? "");
  if (request.method === "POST" && Number(request.headers.get("Content-Length")) > limit) {
    return Response.json({ error: "每批图片合计最多 5 MiB。" }, {
      status: 413,
      headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
    });
  }
  try {
    return await env.IMAGES.getByName("public").fetch(request);
  } catch (cause) {
    console.error("Image store unavailable", cause);
    return Response.json({ error: "暂时无法访问图床，请稍后再试。" }, {
      status: 503,
      headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
    });
  }
}
