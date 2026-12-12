/*
  Naija Opportunity Hub - Cloudflare Worker
  Gives every /opportunity-details?id=... page its own title, description,
  canonical link, heading and summary BEFORE the page reaches the browser,
  so Google sees a unique page instead of an empty "Loading" shell.
  Everything else on the site is served as normal static files.
*/
const SITE = "https://naijaopportunityhub.com.ng";
const SUPABASE_URL = "https://djxornmwvkauhkcuhgxc.supabase.co";
const SUPABASE_KEY = "sb_publishable_EDReCY3JcN4vMuypVfqcMQ_GcTEVuBq";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clip = (s, n) => { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, "") + "…" : s; };

async function getPage(env, url) {
  let res = await env.ASSETS.fetch(new Request(new URL("/opportunity-details", url).href));
  for (let i = 0; i < 2 && res.status >= 300 && res.status < 400; i++) {
    const loc = res.headers.get("Location");
    if (!loc) break;
    res = await env.ASSETS.fetch(new Request(new URL(loc, url).href));
  }
  return res;
}

async function getOpportunity(id) {
  const q = new URLSearchParams({ select: "*", id: "eq." + id, status: "in.(published,closed)", limit: "1" });
  const r = await fetch(SUPABASE_URL + "/rest/v1/opportunities?" + q, {
    headers: { apikey: SUPABASE_KEY, Accept: "application/json" },
    cf: { cacheTtl: 300, cacheEverything: true },
  });
  if (!r.ok) return null;
  const rows = await r.json();
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

function paragraphs(o) {
  const parts = [];
  if (o.description) parts.push(String(o.description));
  if (o.eligibility) parts.push("Eligibility: " + String(o.eligibility));
  return parts.join("\n\n").split(/\n{1,}/).map((t) => t.trim()).filter(Boolean).map((t) => "<p>" + esc(t) + "</p>").join("");
}


// ---------------------------------------------------------------------------
// Job feed: /feeds/jobs.xml and /feeds/jobs.json
// Lists open, published Job listings so job aggregators and partners can read
// them. Each entry links back to its page on this site.
// ---------------------------------------------------------------------------
async function jobFeed(url, format) {
  const today = new Date().toISOString().slice(0, 10);
  const q = new URLSearchParams({
    select: "id,title,organization,description,eligibility,location,deadline,created_at,updated_at,salary,job_type,experience_level",
    status: "eq.published",
    category: "eq.Job",
    or: "(deadline.is.null,deadline.gte." + today + ")",
    order: "created_at.desc",
    limit: "200",
  });
  const r = await fetch(SUPABASE_URL + "/rest/v1/opportunities?" + q, {
    headers: { apikey: SUPABASE_KEY, Accept: "application/json" },
    cf: { cacheTtl: 600, cacheEverything: true },
  });
  if (!r.ok) return new Response("Feed temporarily unavailable", { status: 502 });
  const rows = await r.json();
  const link = (o) => SITE + "/opportunity-details?id=" + o.id;
  const headers = {
    "Cache-Control": "public, max-age=300, s-maxage=900",
    "X-Robots-Tag": "noindex",
  };

  if (format === "json") {
    const body = JSON.stringify({
      source: "Naija Opportunity Hub",
      site: SITE,
      generated: new Date().toISOString(),
      count: rows.length,
      jobs: rows.map((o) => ({
        id: o.id,
        title: o.title,
        company: o.organization,
        location: o.location || "Nigeria",
        country: "NG",
        job_type: o.job_type || null,
        experience: o.experience_level || null,
        salary: o.salary || null,
        description: [o.description, o.eligibility ? "Eligibility: " + o.eligibility : ""].filter(Boolean).join("\n\n"),
        posted: o.created_at,
        updated: o.updated_at,
        deadline: o.deadline || null,
        url: link(o),
      })),
    });
    return new Response(body, { headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
  }

  const cdata = (s) => "<![CDATA[" + String(s == null ? "" : s).replace(/]]>/g, "]]]]><![CDATA[>") + "]]>";
  const items = rows.map((o) =>
    "<job>" +
    "<title>" + cdata(o.title) + "</title>" +
    "<date>" + cdata(new Date(o.created_at).toUTCString()) + "</date>" +
    "<referencenumber>" + cdata(o.id) + "</referencenumber>" +
    "<url>" + cdata(link(o)) + "</url>" +
    "<company>" + cdata(o.organization) + "</company>" +
    "<city>" + cdata(o.location || "Nigeria") + "</city>" +
    "<country>" + cdata("NG") + "</country>" +
    "<description>" + cdata([o.description, o.eligibility ? "Eligibility: " + o.eligibility : ""].filter(Boolean).join("\n\n")) + "</description>" +
    (o.salary ? "<salary>" + cdata(o.salary) + "</salary>" : "") +
    (o.job_type ? "<jobtype>" + cdata(o.job_type) + "</jobtype>" : "") +
    (o.experience_level ? "<experience>" + cdata(o.experience_level) + "</experience>" : "") +
    (o.deadline ? "<expirationdate>" + cdata(o.deadline) + "</expirationdate>" : "") +
    "</job>"
  ).join("");
  const xml = '<?xml version="1.0" encoding="UTF-8"?><source><publisher>Naija Opportunity Hub</publisher><publisherurl>' + SITE + "</publisherurl><lastBuildDate>" + new Date().toUTCString() + "</lastBuildDate>" + items + "</source>";
  return new Response(xml, { headers: { ...headers, "Content-Type": "application/xml; charset=utf-8" } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Any other address (for example the *.workers.dev test address or www) -> the real site, so Google only ever sees one copy.
    if (url.hostname !== "naijaopportunityhub.com.ng" && url.hostname !== "localhost" && !url.hostname.startsWith("127.")) {
      return Response.redirect(SITE + url.pathname + url.search, 301);
    }

    // Old ".html" addresses -> clean address (permanent 301), so Google keeps one version of each page.
    if (url.pathname.endsWith(".html")) {
      if (url.pathname === "/google907913ab728befca.html") return env.ASSETS.fetch(request); // Google ownership file
      const clean = url.pathname === "/index.html" ? "/" : url.pathname.slice(0, -5);
      return Response.redirect(SITE + clean + url.search, 301);
    }

    if (url.pathname === "/feeds/jobs.xml") return jobFeed(url, "xml");
    if (url.pathname === "/feeds/jobs.json") return jobFeed(url, "json");

    const page = await getPage(env, url);
    const id = (url.searchParams.get("id") || "").toLowerCase();
    if (!page.ok) return page;
    if (!UUID.test(id)) {
      // "/opportunity-details" with no valid id is an empty shell: keep it out of Google.
      return new HTMLRewriter()
        .on("head", { element(el) { el.append('<meta name="robots" content="noindex, follow">', { html: true }); } })
        .transform(page);
    }

    let o = null;
    try { o = await getOpportunity(id); } catch (e) { return page; }
    if (!o) {
      return new HTMLRewriter()
        .on("head", { element(el) { el.append('<meta name="robots" content="noindex">', { html: true }); } })
        .transform(page);
    }

    const title = clip(o.title || "Opportunity", 62);
    const fullTitle = title + " | Naija Opportunity Hub";
    const desc = clip(
      o.description ||
        [o.organization, o.category, o.location].filter(Boolean).join(" - ") + ". Eligibility, deadline and how to apply on Naija Opportunity Hub.",
      158
    );
    const canonical = SITE + "/opportunity-details?id=" + id;
    const img = o.image_url && /^https:\/\//i.test(o.image_url) ? o.image_url : SITE + "/naija-opportunity-hub-logo.png";
    const deadline = o.deadline ? String(o.deadline).slice(0, 10) : "";
    // Closed or past-deadline listings stay reachable for people who have the link, but are kept out of Google.
    const stale = o.status === "closed" || (deadline && deadline < new Date().toISOString().slice(0, 10));

    const rewriter = new HTMLRewriter()
      .on("title", { element(el) { el.setInnerContent(fullTitle); } })
      .on('meta[name="description"]', { element(el) { el.setAttribute("content", desc); } })
      .on("head", {
        element(el) {
          el.append(
            (stale ? '<meta name="robots" content="noindex, follow">' : "") +
              '<link rel="canonical" href="' + esc(canonical) + '">' +
              '<meta property="og:type" content="article">' +
              '<meta property="og:title" content="' + esc(fullTitle) + '">' +
              '<meta property="og:description" content="' + esc(desc) + '">' +
              '<meta property="og:url" content="' + esc(canonical) + '">' +
              '<meta property="og:image" content="' + esc(img) + '">' +
              '<meta name="twitter:card" content="summary_large_image">' +
              '<meta name="twitter:title" content="' + esc(fullTitle) + '">' +
              '<meta name="twitter:description" content="' + esc(desc) + '">' +
              '<meta name="twitter:image" content="' + esc(img) + '">',
            { html: true }
          );
        },
      })
      .on("#loadingState", { element(el) { el.setAttribute("hidden", ""); } })
      .on("#detailsContent", { element(el) { el.removeAttribute("hidden"); } })
      .on("#opportunityTitle", { element(el) { el.setInnerContent(o.title || title); } })
      .on("#opportunityOrganisation", { element(el) { el.setInnerContent(o.organization || ""); } })
      .on("#opportunityCategory", { element(el) { if (o.category) el.setInnerContent(o.category); } })
      .on("#factDeadlineVal", { element(el) { if (deadline) el.setInnerContent(deadline); } })
      .on("#factLocationVal", { element(el) { if (o.location) el.setInnerContent(o.location); } })
      .on("#factCategoryVal", { element(el) { if (o.category) el.setInnerContent(o.category); } })
      .on("#opportunityDescription", { element(el) { const h = paragraphs(o); if (h) el.setInnerContent(h, { html: true }); } });

    const out = rewriter.transform(page);
    const headers = new Headers(out.headers);
    headers.set("Cache-Control", "public, max-age=0, s-maxage=300");
    return new Response(out.body, { status: 200, headers });
  },
};
