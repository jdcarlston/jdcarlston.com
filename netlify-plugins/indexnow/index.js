// Tells Bing and the other IndexNow search engines (Yandex, Seznam, Naver…) which pages are new
// or changed after each production deploy, so they show up in search and AI answers sooner.
//
// How it works:
//   1. After the build, it writes /<key>.txt into the site. That file proves the site is yours.
//   2. After a successful production deploy, it reads sitemap.xml, compares each page's
//      <lastmod> with the last deploy (kept in Netlify's build cache), and submits only the
//      pages that are new or changed. The first run submits every page once.
// Deploy previews and branch deploys are skipped. A failed submission never fails the deploy.
//
// Settings live in netlify.toml:
//   [[plugins]]
//   package = "./netlify-plugins/indexnow"
//     [plugins.inputs]
//     key = "..."
//     host = "www.example.com"

const fs = require("fs");
const path = require("path");

const CACHE_FILE = ".indexnow-last-sitemap.json";

// Read every <url> in the sitemap as { loc, lastmod }.
function readSitemap(publishDir) {
  const file = path.join(publishDir, "sitemap.xml");
  if (!fs.existsSync(file)) return [];
  const xml = fs.readFileSync(file, "utf8");
  return [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => ({
    loc: (m[1].match(/<loc>([^<]+)<\/loc>/) || [])[1],
    lastmod: (m[1].match(/<lastmod>([^<]+)<\/lastmod>/) || [])[1] || "",
  })).filter((u) => u.loc);
}

module.exports = {
  onPostBuild({ inputs, constants }) {
    fs.writeFileSync(path.join(constants.PUBLISH_DIR, `${inputs.key}.txt`), inputs.key);
  },

  async onSuccess({ inputs, constants, utils }) {
    if (process.env.CONTEXT !== "production") return console.log("IndexNow: not a production deploy, skipping.");

    const pages = readSitemap(constants.PUBLISH_DIR);
    const cachePath = path.join(constants.PUBLISH_DIR, "..", CACHE_FILE);
    await utils.cache.restore(cachePath);
    const before = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, "utf8")) : {};

    // New pages, or pages whose lastmod changed. Pages without a lastmod go in on the first run only.
    const changed = pages
      .filter((p) => !(p.loc in before) || (p.lastmod && before[p.loc] !== p.lastmod))
      .map((p) => p.loc)
      .filter((loc) => new URL(loc).host === inputs.host);

    if (changed.length) {
      try {
        const res = await fetch("https://api.indexnow.org/indexnow", {
          method: "POST",
          headers: { "Content-Type": "application/json; charset=utf-8" },
          body: JSON.stringify({
            host: inputs.host,
            key: inputs.key,
            keyLocation: `https://${inputs.host}/${inputs.key}.txt`,
            urlList: changed.slice(0, 10000),
          }),
        });
        console.log(`IndexNow: sent ${changed.length} page(s), answer ${res.status}.`);
        if (res.status >= 400) return; // keep the old cache so these pages are tried again next deploy
      } catch (err) {
        return console.log(`IndexNow: couldn't reach the service (${err.message}). Will retry next deploy.`);
      }
    } else {
      console.log("IndexNow: no new or changed pages.");
    }

    fs.writeFileSync(cachePath, JSON.stringify(Object.fromEntries(pages.map((p) => [p.loc, p.lastmod]))));
    await utils.cache.save(cachePath);
  },
};
