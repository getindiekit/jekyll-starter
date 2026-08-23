import { execSync } from "node:child_process";
import fs from "node:fs";
import process from "node:process";

import jwt from "jsonwebtoken";

import { captureLocalStore } from "./local-store-guard.mjs";

if (fs.existsSync(".env")) process.loadEnvFile(".env");

const INDIEKIT = process.env.INDIEKIT_URL || "http://localhost:3000";
const SITE = process.env.PUBLICATION_URL || "http://localhost:8080";
const SECRET = process.env.SECRET;
const MARKER = `SMOKE_${Math.random().toString(36).slice(2, 10)}`;

if (!SECRET) {
  console.error("SECRET is not set. Copy .env.example to .env and fill it in.");
  process.exit(1);
}

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

/** Run an assertion step; a thrown error (bad fetch, poll timeout, missing
 * upstream value) becomes a FAIL for `name` instead of crashing the script. */
const step = async (name, fn) => {
  try {
    await fn();
  } catch (error) {
    check(name, false, error.message);
  }
};

const token = jwt.sign({ me: SITE, scope: "create delete" }, SECRET, {
  expiresIn: "10m",
});

/** jekyll clean is Jekyll's documented output cleaner; build alone can leave stale files. */
const build = () =>
  execSync("bundle exec jekyll clean && bundle exec jekyll build --quiet", {
    stdio: "ignore",
  });

/** Poll a URL until it returns the wanted status, following redirects. */
const poll = async (url, want, timeoutMs = 20_000) => {
  const deadline = Date.now() + timeoutMs;
  let last = 0;
  while (Date.now() < deadline) {
    const response = await fetch(url, { redirect: "follow" });
    last = response.status;
    if (last === want) return response;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${url} never returned ${want} (last was ${last})`);
};

let created, location, page, html, path;

// Snapshot the store before publishing, so we can prove the post landed here.
const storeGained = captureLocalStore();

// 1. publish
await step("publish returns 202", async () => {
  created = await fetch(`${INDIEKIT}/micropub`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ h: "entry", content: `${MARKER} smoke test` }),
  });
  check("publish returns 202", created.status === 202, `got ${created.status}`);
});

await step("response carries a Location header", async () => {
  if (!created) throw new Error("no response from publish request");
  location = created.headers.get("location");
  check("response carries a Location header", Boolean(location), location || "none");
});

// Refuse to build or delete against an Indiekit that does not write to this repo.
if (location && !storeGained()) {
  console.error(
    "\nNo new .md file appeared under ./_articles, ./_bookmarks, ./_likes, ./_notes,\n" +
      `./_photos, or ./_replies after publishing to ${INDIEKIT}.\n` +
      "That is not the Indiekit this repo configures, and this test writes and\n" +
      "deletes posts. Aborting rather than touching an instance we do not own.\n" +
      `Set INDIEKIT_URL to your own instance (default http://localhost:3000).`,
  );
  process.exit(1);
}

// 2. the reported URL resolves, following redirects
await step("reported URL resolves to 200", async () => {
  build();
  if (!location) throw new Error("no Location header to poll");
  page = await poll(location, 200);
  check("reported URL resolves to 200", page.status === 200, location);
});

// 3. the body contains this post's marker
await step("page body contains the marker", async () => {
  if (!page) throw new Error("no page fetched");
  html = await page.text();
  check("page body contains the marker", html.includes(MARKER), MARKER);
});

// 4. the post is linked from the index
await step("index links the post", async () => {
  if (!location) throw new Error("no Location header to check");
  path = new URL(location).pathname;
  const index = await (await fetch(`${SITE}/`)).text();
  check("index links the post", index.includes(path), path);
});

// 5. deleting it unpublishes it
// Without MongoDB, @indiekit/endpoint-micropub's post-data read() has no
// null guard on `application.collections.get("posts")` and throws — delete()
// calls read(), so this can never pass in that (supported) configuration.
// See https://github.com/getindiekit/indiekit/issues/904
let skipped = 0;
if (process.env.MONGO_URL) {
  await step("deleted post returns 404", async () => {
    if (!location) throw new Error("no Location header to delete");
    const deleted = await fetch(`${INDIEKIT}/micropub`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ action: "delete", url: location }),
    });
    // Report the delete response. Without this, "Indiekit refused the delete"
    // and "the generator left stale output" produce an identical failure.
    if (!deleted.ok) {
      throw new Error(
        `delete request returned ${deleted.status}: ${(await deleted.text()).slice(0, 200)}`,
      );
    }
    build();
    await poll(location, 404);
    check("deleted post returns 404", true, path);
  });
} else {
  skipped++;
  console.log(
    "skip deleted post returns 404 — requires MongoDB (upstream: delete needs a posts collection)",
  );
}

const failed = results.filter((r) => !r.ok).length;
const passed = results.length - failed;
const skipNote = skipped ? `, ${skipped} skipped` : "";
console.log(`\n${passed}/${results.length} assertions passed${skipNote}`);
process.exit(failed === 0 ? 0 : 1);
