// 1. Old Cloudflare Pages host -> canonical domain. Exact-host match so branch-preview
//    hosts and the custom domain are never redirected.
// 2. Old monograph URLs -> slug-only URLs (since 2026-09-20). Monographs used to live
//    at /landing/inci_<ingredient_id>_<slug>; ingredient_id is a database autoincrement
//    that changed on every full rebuild, so every id ever published 301s to
//    /landing/<slug>, in every locale. One regex here instead of thousands of
//    `_redirects` rules (Pages caps those at 2,000 static).
// 3. Retired monographs -> the closest live page (since 2026-09-27). The monograph set
//    follows the free sample, so a pinned product that leaves the corpus takes the pages
//    of its ingredients with it (10 in the 2026.09 refresh). Each retired slug 301s, in
//    every locale, to its category hub, or an allergen to its entry on the EU allergen
//    page. Only a real 404 is redirected: if a later refresh brings the monograph back,
//    the page is served and its RETIRED row is dead weight to prune.
// 4. Alternate spellings of a live monograph -> that monograph (since 2026-11-28). Search
//    Console still showed old URLs whose slug never existed under the slug-only scheme
//    (e.g. inci_136_water_aqua -> /landing/water_aqua, a 404): each alias 301s, in every
//    locale and through rule 2, straight to the one live page for that ingredient.
// Everything else falls through to the static assets (404.html, _headers unchanged).
const OLD_HOST = "cosmetics-skincare-database.pages.dev";
const NEW_HOST = "incidb.dataengineered.io";
const OLD_MONOGRAPH = /^(\/(?:es|de|fr|pt-br))?\/landing\/inci_\d+_([a-z0-9_]+)\/?$/;
const MONOGRAPH = /^(\/(?:es|de|fr|pt-br))?\/landing\/([a-z0-9_]+)\/?$/;
const RETIRED = {
  // 2026.09 refresh (public #21); target = the hub the page linked to, locale prefix added
  acid_orange_7: "/landing/fragrance_colour",
  acid_yellow_3: "/landing/fragrance_colour",
  amylcinnamyl_alcohol: "/eu-fragrance-allergens/#entry-74",
  isopentyldiol: "/landing/solvents",
  mel: "/landing/skin_conditioning",
  ppg_15_stearyl_ether: "/landing/skin_conditioning",
  ppg_9: "/landing/skin_conditioning",
  sodium_cocoamphoacetate: "/landing/surfactants_cleansing",
  succinic_acid: "/landing/fragrance_colour",
  tropolone: "/landing/skin_conditioning",
};

// Alias -> live slug. Only slugs with no page of their own; the target must exist.
const ALIASES = {
  water_aqua: "aqua",
  glycerine: "glycerin",
  citrus_limon_lemon_peel_oil: "citrus_limon_peel_oil",
  aloe_vera_extract: "aloe_barbadensis_leaf_extract",
  avena_sativa_oat_kernel_extract: "avena_sativa_kernel_extract",
  cocos_nucifera_coconut_oil: "cocos_nucifera_oil",
  liquorice_glycyrrhiza_glabra_extract: "glycyrrhiza_glabra_root_extract",
};

// Repo-only files. Pages serves the whole repository root, so without this the
// translation catalogs, the build scripts, their config, the README and dotfiles
// would be downloadable from the site. They get the site's normal 404 instead
// (they stay in the GitHub repository), as do the Kaggle upload files, examples,
// notebooks, tests, the changelog, the GitHub community files and the i18n tool's
// marker file in each language folder. Anything a page, llms.txt or a listing
// links stays served.
const REPO_ONLY_PREFIXES = ["/locales/", "/scripts/", "/kaggle/", "/examples/", "/notebooks/", "/tests/"];
const REPO_ONLY_FILES = new Set([
  "/i18n.config.json", "/readme.md", "/vercel.json", "/requirements.txt",
  "/changelog.md", "/contributing.md", "/code_of_conduct.md", "/security.md", "/assets/readme.md",
  "/es/_i18n-generated.txt", "/de/_i18n-generated.txt", "/fr/_i18n-generated.txt", "/pt-br/_i18n-generated.txt",
  "/spec.md", "/docs/schema.sql",
  "/assets/og-image.html", // the render source of og-image.png, not a page
]);

// Matched on the decoded, slash-collapsed, lower-cased path, because the asset
// server also answers /locales%2Fes.json and //locales/es.json.
function isRepoOnly(pathname) {
  let path;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return true; // malformed escapes never name a real page
  }
  path = path.replace(/\/{2,}/g, "/").toLowerCase();
  // Pages serves x.html at /x and redirects /x.html and /x/ there: an .html entry covers all three.
  if (REPO_ONLY_FILES.has(path) || REPO_ONLY_FILES.has(`${path.replace(/\/$/, "")}.html`)) return true;
  if (REPO_ONLY_PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
  // dotfiles and dot-segments (.gitignore, .github/, ..), but keep /.well-known/ usable
  return path.split("/").some((seg) => seg.startsWith(".") && seg !== ".well-known");
}

export async function onRequest({ request, env, next }) {
  const url = new URL(request.url);
  if (url.hostname === OLD_HOST) {
    url.hostname = NEW_HOST;
    return Response.redirect(url.toString(), 301);
  }
  if (isRepoOnly(url.pathname)) {
    // A path that cannot exist makes Pages answer with 404.html, as for any unknown URL.
    const missing = await env.ASSETS.fetch(new URL("/__not_found__", url).toString());
    return new Response(missing.body, { status: 404, headers: missing.headers });
  }
  const m = OLD_MONOGRAPH.exec(url.pathname);
  if (m) {
    const slug = Object.prototype.hasOwnProperty.call(ALIASES, m[2]) ? ALIASES[m[2]] : m[2];
    url.pathname = `${m[1] || ""}/landing/${slug}`;
    return Response.redirect(url.toString(), 301);
  }
  const r = MONOGRAPH.exec(url.pathname);
  if (r && Object.prototype.hasOwnProperty.call(ALIASES, r[2])) {
    url.pathname = `${r[1] || ""}/landing/${ALIASES[r[2]]}`;
    return Response.redirect(url.toString(), 301);
  }
  if (r && Object.prototype.hasOwnProperty.call(RETIRED, r[2])) {
    // Probe with a query string: on 2026-09-27 the bare URLs of monographs deleted from the
    // deployment still answered 200 from an edge copy (Age > 2 days; /landing/* is
    // max-age 1 day + stale-while-revalidate 7 days), while the same path with any query
    // answered the real 404.
    const probe = new URL(url);
    probe.search = "?retired-probe";
    const found = await next(new Request(probe.toString(), request));
    if (found.status !== 404) return next();
    const [path, hash] = RETIRED[r[2]].split("#");
    url.pathname = `${r[1] || ""}${path}`;
    url.search = "";
    url.hash = hash ? `#${hash}` : "";
    return Response.redirect(url.toString(), 301);
  }
  return next();
}
