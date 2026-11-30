import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const namespaceId = process.env.NAMESPACE_ID?.trim();
if (!namespaceId || !/^[0-9a-f]{32}$/i.test(namespaceId)) {
  console.error("请设置有效的 NAMESPACE_ID。");
  process.exit(1);
}

const root = fileURLToPath(new URL("../", import.meta.url));
const directory = mkdtempSync(join(tmpdir(), "imgh-deploy-"));
try {
  for (const folder of ["functions", "lib", "public"]) {
    cpSync(join(root, "pages", folder), join(directory, folder), { recursive: true });
  }
  writeFileSync(join(directory, "wrangler.json"), JSON.stringify({
    name: "imgh",
    compatibility_date: "2026-11-27",
    pages_build_output_dir: "./public",
    env: {
      production: { kv_namespaces: [{ binding: "IMGH_KV", id: namespaceId }] },
    },
  }), { mode: 0o600 });

  const wrangler = join(root, "node_modules/wrangler/bin/wrangler.js");
  const env = { ...process.env };
  delete env.NAMESPACE_ID;
  const result = spawnSync(process.execPath, [wrangler, "pages", "deploy", "--branch", "main"], {
    cwd: directory, env, stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(directory, { recursive: true, force: true });
}
