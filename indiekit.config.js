import fs from "node:fs";
import process from "node:process";

if (fs.existsSync(".env")) process.loadEnvFile(".env");

const postType = (collection) => ({
  post: {
    path: `_${collection}/{slug}.md`,
    url: `${collection}/{slug}`,
  },
  media: {
    path: `media/${collection}/{filename}`,
    url: `media/${collection}/{filename}`,
  },
});

export default {
  plugins: ["@indiekit/preset-jekyll", "@indiekit/store-file-system"],
  publication: {
    me: process.env.PUBLICATION_URL || "http://localhost:8080",
    postTypes: {
      article: postType("articles"),
      bookmark: postType("bookmarks"),
      like: postType("likes"),
      note: postType("notes"),
      photo: postType("photos"),
      reply: postType("replies"),
    },
  },
  "@indiekit/store-file-system": { directory: "./" },
};
