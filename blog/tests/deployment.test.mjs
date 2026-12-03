import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("production pages and assets work under the project URL prefix", () => {
  const destination = mkdtempSync(join(tmpdir(), "forge-lab-pages-"));
  try {
    const build = spawnSync("hugo", ["--destination", destination], {
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      encoding: "utf8",
    });
    assert.equal(build.status, 0, build.error?.message ?? build.stderr);
    const homepage = readFileSync(join(destination, "index.html"), "utf8");
    assert.match(homepage, /rel="canonical" href="https:\/\/microsoft\.github\.io\/forge-lab\/"/);

    for (const file of readdirSync(destination, { recursive: true }).filter((file) => file.endsWith(".html"))) {
      const html = readFileSync(join(destination, file), "utf8");
      for (const [, attribute, value] of html.matchAll(/\b(href|src)="([^"]+)"/g)) {
        if (!value.startsWith("/") || value.startsWith("//")) continue;
        assert.ok(value.startsWith("/forge-lab/"), `${file}: ${attribute}=${value} escapes the project prefix`);
        const path = decodeURIComponent(new URL(value, "https://microsoft.github.io").pathname.slice("/forge-lab/".length));
        const target = join(destination, path, path.endsWith("/") || path === "" ? "index.html" : "");
        assert.ok(statSync(target).isFile(), `${file}: missing ${value}`);
      }
    }
    for (const file of ["index.xml", "sitemap.xml"]) {
      const xml = readFileSync(join(destination, file), "utf8");
      assert.ok(xml.includes("https://microsoft.github.io/forge-lab/"), file);
      assert.ok(!xml.includes("https://forge-blog.github.io/"), file);
    }
  } finally {
    rmSync(destination, { recursive: true, force: true });
  }
});
