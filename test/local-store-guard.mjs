import fs from "node:fs";

/** Recursively list every .md file under `dir` (relative paths). */
const listMdFiles = (dir) => {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...listMdFiles(path));
    else if (entry.name.endsWith(".md")) out.push(path);
  }
  return out;
};

/** Snapshot the store's .md files now; the returned function reports whether a
 * NEW .md file has appeared since. Never derives a file path from a URL, so it
 * works for any path/url combination. */
export const captureLocalStore = (
  dirs = ["_articles", "_bookmarks", "_likes", "_notes", "_photos", "_replies"],
) => {
  const list = () => dirs.flatMap((dir) => listMdFiles(dir));
  const before = new Set(list());
  return () => list().some((file) => !before.has(file));
};
