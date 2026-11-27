import { SITE } from "../../lib/profile";
import type { RequestHandler } from "./$types";

export const prerender = true;

/** Site-relative path of every page; add new routes here. */
const PAGES = ["/"];

export const GET: RequestHandler = () => {
  const urls = PAGES.map(
    (path) => `  <url><loc>${new URL(path, SITE.url).href}</loc></url>`
  ).join("\n");
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
    { headers: { "Content-Type": "application/xml" } }
  );
};
