import { execSync } from "node:child_process";
import fs from "node:fs";
import process from "node:process";

import jwt from "jsonwebtoken";

import { captureLocalStore } from "./local-store-guard.mjs";

if (fs.existsSync(".env")) process.loadEnvFile(".env");

const INDIEKIT = process.env.INDIEKIT_URL || "http://localhost:3000";
const SITE = process.env.PUBLICATION_URL || "http://localhost:8080";
const SECRET = process.env.SECRET;

if (!SECRET) {
  console.error("SECRET is not set. Copy .env.example to .env and fill it in.");
  process.exit(1);
}

const token = jwt.sign({ me: SITE, scope: "create media" }, SECRET, {
  expiresIn: "10m",
});

const LIKED = "https://example.com/y";

// Upload a 1×1 GIF FIRST, so the photo post can reference an image that really
// exists on this site. Testing a photo post against an off-site URL proves only
// that a string was copied into an attribute — it never exercises the flow a
// user actually takes: upload, then post referencing the upload.
const gif = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64",
);
const form = new FormData();
form.append("file", new Blob([gif], { type: "image/gif" }), "pixel.gif");

const upload = await fetch(`${INDIEKIT}/media`, {
  method: "POST",
  headers: { authorization: `Bearer ${token}` },
  body: form,
});
const PHOTO = upload.headers.get("location");

if (!PHOTO) {
  console.error(
    `Media upload to ${INDIEKIT}/media returned no Location header ` +
      `(status ${upload.status}). The photo post cannot reference an uploaded image.`,
  );
  process.exit(1);
}

// Indiekit relativises media URLs that live on the publication's own host, so
// the upload's absolute Location becomes a site-relative src in the post.
// Compare paths, which holds whichever form is stored.
const PHOTO_PATH = new URL(PHOTO, SITE).pathname;

// Every other type below gets a run-unique slug for free: with no `name`,
// @indiekit/endpoint-micropub slugs from the publish timestamp
// (md5(published).slice(0, 5)). The article has a `name`, so it slugs from
// that instead (excerpt(name, 5)) — constant name, constant slug. On a
// second run, store-file-system's createFile() finds _articles/an-article.md
// already on disk and silently no-ops (no write, no error, no new post),
// which is exactly what breaks idempotency here. Fold in a run-unique
// timestamp so the article's slug changes every run too.
const RUN_ID = Date.now();

// [type, properties, strings the page must contain, strings it must not]
const TYPES = [
  ["article", { name: `An Article ${RUN_ID}`, content: "MARKER_article" }, ["MARKER_article"]],
  ["note", { content: "MARKER_note" }, ["MARKER_note"]],
  ["bookmark", { "bookmark-of": "https://example.com/x", content: "MARKER_bookmark" }, ["MARKER_bookmark"]],
  // preset-jekyll writes likes as front matter only — no body content — so
  // there is no MARKER to assert; the like-of URL is what the layout renders.
  ["like", { "like-of": LIKED }, [LIKED]],
  ["reply", { "in-reply-to": "https://example.com/z", content: "MARKER_reply" }, ["MARKER_reply"]],
  // `{"url"=>` is what Liquid renders when a template stringifies the photo
  // mapping instead of reading `.url` — and the naive render still contains
  // PHOTO_PATH, so only banning this token catches the bug.
  ["photo", { photo: PHOTO, content: "MARKER_photo" }, ["MARKER_photo", PHOTO_PATH], [`{"url"=>`]],
];

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name.padEnd(9)} ${detail}`);
};

/** Run an assertion step; a thrown error (null Location, bad fetch, missing
 * marker) becomes a FAIL for `name` instead of crashing the script. */
const step = async (name, fn) => {
  try {
    await fn();
  } catch (error) {
    check(name, false, error.message);
  }
};

/** These tests publish (and smoke.mjs deletes). If INDIEKIT_URL answers from
 * an Indiekit that is not this repo's, the write lands in someone else's
 * store — so bail out before building or deleting anything. */
const localStoreHasNewPost = captureLocalStore();
const assertLocalStore = () => {
  if (localStoreHasNewPost()) return;
  console.error(
    "No new .md file appeared under ./_articles, ./_bookmarks, ./_likes, ./_notes,\n" +
      `./_photos, or ./_replies after publishing to ${INDIEKIT}.\n` +
      "That is not the Indiekit this repo configures, and these tests write and\n" +
      "delete posts. Aborting rather than touching an instance we do not own.\n" +
      `Set INDIEKIT_URL to your own instance (default http://localhost:3000).`,
  );
  process.exit(1);
};

const published = [];
for (const [type, properties, wants, banned = []] of TYPES) {
  const response = await fetch(`${INDIEKIT}/micropub`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ h: "entry", ...properties }),
  });
  const location = response.headers.get("location");
  if (location) assertLocalStore();
  published.push([type, location, wants, banned]);
}

// The uploaded image itself must be served — the photo post above links to it.
published.push(["media", PHOTO, [], []]);

execSync("bundle exec jekyll clean && bundle exec jekyll build --quiet", {
  stdio: "ignore",
});

// Guard against a collection rendering flat. A collection declared `output:
// true` without a trailing-slash `permalink` makes Jekyll emit
// `_site/<collection>/<slug>.html` instead of `_site/<collection>/<slug>/index.html`.
// http-server cannot tell the two apart over HTTP — it has `.html` fallback on
// by default, so `/notes/hello` answers 200 either way — so this can only be
// caught by looking at the built output on disk. Not a counted assertion: it
// exits the whole run before the HTTP checks below if it fires.
const COLLECTIONS = ["articles", "bookmarks", "likes", "notes", "photos", "replies"];
const flatCollections = COLLECTIONS.filter((collection) => {
  const dir = `_site/${collection}`;
  if (!fs.existsSync(dir)) return false;
  return fs
    .readdirSync(dir)
    .some((entry) => entry.endsWith(".html") && entry !== "index.html");
});
if (flatCollections.length) {
  for (const collection of flatCollections) {
    console.error(
      `${collection} rendered flat (_site/${collection}/*.html instead of */index.html) — ` +
        `its entry in _config.yml needs a permalink ending in /`,
    );
  }
  process.exit(1);
}

for (const [type, url, wants, banned] of published) {
  await step(type, async () => {
    if (!url) throw new Error("publish returned no Location header");
    const response = await fetch(url, { redirect: "follow" });
    if (response.status !== 200) throw new Error(`${response.status} ${url}`);

    // The upload must be served AS an image — an HTML error page also returns
    // 200, so the status alone proves nothing.
    if (type === "media") {
      const contentType = response.headers.get("content-type") || "";
      if (!contentType.startsWith("image/")) {
        throw new Error(
          `${url} served as ${contentType || "no content-type"}, not an image`,
        );
      }
      return check(type, true, url);
    }

    const html = await response.text();
    const problems = [
      ...wants.filter((w) => !html.includes(w)).map((w) => `lacks ${w}`),
      ...banned.filter((b) => html.includes(b)).map((b) => `contains ${b}`),
    ];
    if (problems.length) throw new Error(`${url} ${problems.join("; ")}`);
    check(type, true, url);
  });
}

console.log(`\n${published.length - failed}/${published.length} resolve`);
process.exit(failed === 0 ? 0 : 1);
