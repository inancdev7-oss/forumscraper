import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeHtmlEntities,
  extractAnchors,
  extractPlainTextUrls,
  unwrapRedirectUrl,
} from "../src/html.js";
import { matchUrlDomain, parseDomainList } from "../src/domains.js";
import { discoverThreadUrls, isThreadPaginationAnchor } from "../src/pagination.js";
import { detectGalleryItems, extractSingleMediaContext, inspectTargetUrl } from "../src/inspector.js";
import { formatFetchError, formatHttpError } from "../src/errors.js";
import { scrapeForums } from "../src/scraper.js";
import { formatResults } from "../src/export.js";

test("parseDomainList and matchUrlDomain handle subdomains and normalization", () => {
  const domains = parseDomainList("https://www.GitHub.com/foo, mega.nz\ndrive.google.com");
  assert.deepEqual(domains, ["www.github.com", "mega.nz", "drive.google.com"]);

  assert.equal(matchUrlDomain("https://gist.github.com/abc", domains), "www.github.com");
  assert.equal(matchUrlDomain("https://github.com/user/repo", domains), "www.github.com");
  assert.equal(matchUrlDomain("https://mega.nz/file/123", domains), "mega.nz");
  assert.equal(matchUrlDomain("https://evilgithub.com/phish", domains), null);

  assert.equal(
    matchUrlDomain("https://gist.github.com/abc", ["github.com"], { includeSubdomains: false }),
    null
  );
  assert.equal(
    matchUrlDomain("https://github.com/abc", ["github.com"], { includeSubdomains: false }),
    "github.com"
  );
});

test("HTML extraction decodes entities, extracts anchors, plain-text URLs, and unwraps redirects", () => {
  assert.equal(decodeHtmlEntities("a &amp; b &#x2F; c"), "a & b / c");

  const html = `
    <html>
      <head><script>var ignore = "https://github.com/ignored-in-script";</script></head>
      <body>
        <a href="/go?url=https%3A%2F%2Fmega.nz%2Ffile%2Fxyz" rel="nofollow">Download File</a>
        <a href="https://github.com/inancdev7-oss/forumscraper?a=1&amp;b=2">Repo</a>
        <pre>Mirror: https://drive.google.com/file/d/999/view).</pre>
      </body>
    </html>
  `;

  const anchors = extractAnchors(html, "https://forum.example.com/threads/test.1/");
  assert.equal(anchors.length, 2);
  assert.equal(unwrapRedirectUrl(anchors[0].url), "https://mega.nz/file/xyz");
  assert.equal(anchors[1].url, "https://github.com/inancdev7-oss/forumscraper?a=1&b=2");
  assert.equal(anchors[1].text, "Repo");

  const plainUrls = extractPlainTextUrls(html);
  assert.ok(plainUrls.includes("https://drive.google.com/file/d/999/view"));
  assert.ok(!plainUrls.some((u) => u.includes("ignored-in-script")));
});

test("isThreadPaginationAnchor recognizes same-thread pagination and rejects unrelated links", () => {
  const seed = "https://forum.example.com/threads/awesome-tools.42/";
  assert.equal(
    isThreadPaginationAnchor(
      { url: "https://forum.example.com/threads/awesome-tools.42/page-2", rel: "next", text: "Next", ariaLabel: "", title: "", className: "" },
      seed
    ),
    true
  );
  assert.equal(
    isThreadPaginationAnchor(
      { url: "https://forum.example.com/threads/awesome-tools.42/?page=3", rel: "", text: "3", ariaLabel: "", title: "", className: "" },
      seed
    ),
    true
  );
  assert.equal(
    isThreadPaginationAnchor(
      { url: "https://forum.example.com/threads/other-topic.99/page-2", rel: "next", text: "Next", ariaLabel: "", title: "", className: "" },
      seed
    ),
    false
  );
  assert.equal(
    isThreadPaginationAnchor(
      { url: "https://external.example.org/threads/awesome-tools.42/page-2", rel: "next", text: "Next", ariaLabel: "", title: "", className: "" },
      seed
    ),
    false
  );
});

test("discoverThreadUrls extracts thread links from index and filters out noise", () => {
  const indexUrl = "https://forum.example.com/forums/resources/";
  const anchors = [
    { url: "https://forum.example.com/threads/one.10/", rel: "", text: "One", ariaLabel: "", title: "", className: "" },
    { url: "https://forum.example.com/threads/two.20/#post-5", rel: "", text: "Two", ariaLabel: "", title: "", className: "" },
    { url: "https://forum.example.com/login", rel: "", text: "Login", ariaLabel: "", title: "", className: "" },
    { url: "https://forum.example.com/forums/resources/page-2", rel: "next", text: "2", ariaLabel: "", title: "", className: "" },
  ];

  const discovered = discoverThreadUrls(anchors, indexUrl);
  assert.deepEqual(discovered, [
    "https://forum.example.com/threads/one.10/",
    "https://forum.example.com/threads/two.20/",
  ]);
});

test("extractSingleMediaContext extracts streaming video metadata and ignores related sidebar for gallery classification", () => {
  const videoHtml = `
    <html>
      <head>
        <title>Watch Neon Sunset 4K - StreamHost</title>
        <meta property="og:title" content="Neon Sunset 4K">
        <meta property="og:description" content="Captured over the coast">
        <meta property="og:video:width" content="3840">
        <meta property="og:video:height" content="2160">
        <meta property="video:duration" content="03:45">
        <meta name="keywords" content="4k, sunset, nature">
        <script type="application/ld+json">
          {
            "@type": "VideoObject",
            "name": "Neon Sunset 4K",
            "uploadDate": "2026-10-01",
            "author": { "name": "inanc" },
            "contentUrl": "https://cdn.streamhost.example/neon.mp4"
          }
        </script>
      </head>
      <body>
        <video poster="/posters/neon.jpg">
          <source src="https://cdn.streamhost.example/master.m3u8" type="application/x-mpegURL">
        </video>
        <aside class="related">
          <a href="/watch/rel1"><img src="/thumbs/rel1.jpg" alt="Related 1"></a>
          <a href="/watch/rel2"><img src="/thumbs/rel2.jpg" alt="Related 2"></a>
          <a href="/watch/rel3"><img src="/thumbs/rel3.jpg" alt="Related 3"></a>
        </aside>
      </body>
    </html>
  `;

  const galleryCheck = detectGalleryItems(videoHtml, "https://streamhost.example/watch/neon");
  assert.equal(galleryCheck.isGallery, false);

  const ctx = extractSingleMediaContext(videoHtml, "https://streamhost.example/watch/neon");
  assert.equal(ctx.pageTitle, "Neon Sunset 4K");
  assert.equal(ctx.mediaType, "video");
  assert.equal(ctx.description, "Captured over the coast");
  assert.equal(ctx.dimensions, "3840x2160");
  assert.equal(ctx.duration, "03:45");
  assert.equal(ctx.author, "inanc");
  assert.equal(ctx.publishedAt, "2026-10-01");
  assert.equal(ctx.posterUrl, "https://streamhost.example/posters/neon.jpg");
  assert.ok(ctx.mediaUrls.includes("https://cdn.streamhost.example/master.m3u8"));
  assert.ok(ctx.mediaUrls.includes("https://cdn.streamhost.example/neon.mp4"));
  assert.deepEqual(ctx.tags, ["4k", "sunset", "nature"]);
});

test("scrapeForums deep-inspects single streaming pages, direct files, and paginated galleries", async () => {
  const mockPages = new Map([
    [
      "https://forum.example.com/threads/media-pack.1/",
      {
        ok: true,
        status: 200,
        contentType: "text/html",
        html: `
          <a href="https://streamhost.example/watch/clip1">Clip 1</a>
          <a href="https://galleryhost.example/album/summer">Summer Album</a>
          <a href="/threads/media-pack.1/page-2" rel="next">Next</a>
        `,
      },
    ],
    [
      "https://forum.example.com/threads/media-pack.1/page-2",
      {
        ok: true,
        status: 200,
        contentType: "text/html",
        html: `<p>Direct video: https://cdn.streamhost.example/raw-bonus.mp4</p>`,
      },
    ],
    [
      "https://streamhost.example/watch/clip1",
      {
        ok: true,
        status: 200,
        contentType: "text/html",
        html: `
          <html>
            <head><title>Clip 1 Title</title><meta name="description" content="Single stream clip"></head>
            <body><video src="https://cdn.streamhost.example/clip1.mp4" poster="/p1.jpg"></video></body>
          </html>
        `,
      },
    ],
    [
      "https://galleryhost.example/album/summer",
      {
        ok: true,
        status: 200,
        contentType: "text/html",
        html: `
          <html>
            <head><title>Summer Album</title></head>
            <body>
              <a href="/view/photo1"><img src="/thumbs/p1.jpg" alt="Beach Sunrise"></a>
              <a href="/view/video2"><img src="/thumbs/v2.jpg" alt="Surfing Clip"></a>
              <a href="/album/summer?page=2" rel="next">Next Page</a>
            </body>
          </html>
        `,
      },
    ],
    [
      "https://galleryhost.example/album/summer?page=2",
      {
        ok: true,
        status: 200,
        contentType: "text/html",
        html: `
          <html>
            <head><title>Summer Album - Page 2</title></head>
            <body>
              <a href="https://galleryhost.example/files/direct-photo3.jpg"><img src="/thumbs/p3.jpg" alt="Direct Photo 3"></a>
              <a href="/view/photo4"><img src="/thumbs/p4.jpg" alt="Night Sky"></a>
            </body>
          </html>
        `,
      },
    ],
    [
      "https://galleryhost.example/view/photo1",
      {
        ok: true,
        status: 200,
        contentType: "text/html",
        html: `
          <html>
            <head>
              <title>Beach Sunrise Photo</title>
              <meta property="og:image" content="https://cdn.galleryhost.example/full/photo1.jpg">
              <meta property="og:image:width" content="2048">
              <meta property="og:image:height" content="1365">
            </head>
            <body><p>Size: 4.2 MB</p></body>
          </html>
        `,
      },
    ],
    [
      "https://galleryhost.example/view/video2",
      {
        ok: true,
        status: 200,
        contentType: "text/html",
        html: `
          <html>
            <head><title>Surfing Clip</title><meta property="video:duration" content="01:12"></head>
            <body><video src="https://cdn.galleryhost.example/full/video2.mp4"></video></body>
          </html>
        `,
      },
    ],
    [
      "https://galleryhost.example/view/photo4",
      {
        ok: true,
        status: 200,
        contentType: "text/html",
        html: `
          <html>
            <head><title>Night Sky</title></head>
            <body><img src="https://cdn.galleryhost.example/full/photo4.png" alt="Stars"></body>
          </html>
        `,
      },
    ],
    [
      "https://cdn.streamhost.example/raw-bonus.mp4",
      {
        ok: true,
        status: 200,
        contentType: "video/mp4",
        contentLength: String(15 * 1024 * 1024),
        html: "",
      },
    ],
  ]);

  const mockFetcher = async (url) => {
    const entry = mockPages.get(url);
    if (!entry) return { ok: false, status: 404, finalUrl: url, contentType: "text/html", html: "" };
    return { finalUrl: url, ...entry };
  };

  const summary = await scrapeForums({
    urls: ["https://forum.example.com/threads/media-pack.1/"],
    domains: ["streamhost.example", "galleryhost.example"],
    delayMs: 0,
    fetcher: mockFetcher,
  });

  assert.equal(summary.pagesScanned, 2);
  assert.equal(summary.uniqueUrlsFound, 3);
  assert.equal(summary.totalItemsExtracted, 6);

  const singleResult = summary.results.find((r) => r.url === "https://streamhost.example/watch/clip1");
  assert.equal(singleResult.inspection.kind, "single");
  assert.equal(singleResult.inspection.pageTitle, "Clip 1 Title");
  assert.equal(singleResult.inspection.items[0].mediaType, "video");
  assert.ok(singleResult.inspection.items[0].mediaUrls.includes("https://cdn.streamhost.example/clip1.mp4"));

  const galleryResult = summary.results.find((r) => r.url === "https://galleryhost.example/album/summer");
  assert.equal(galleryResult.inspection.kind, "gallery");
  assert.equal(galleryResult.inspection.galleryPagesScanned, 2);
  assert.equal(galleryResult.inspection.itemCount, 4);
  const photo1 = galleryResult.inspection.items.find((i) => i.pageTitle === "Beach Sunrise Photo");
  assert.equal(photo1.mediaType, "photo");
  assert.equal(photo1.dimensions, "2048x1365");
  assert.equal(photo1.fileSize, "4.2 MB");
  const video2 = galleryResult.inspection.items.find((i) => i.pageTitle === "Surfing Clip");
  assert.equal(video2.mediaType, "video");
  assert.equal(video2.duration, "01:12");
  const directPhoto3 = galleryResult.inspection.items.find((i) => i.itemUrl.endsWith("direct-photo3.jpg"));
  assert.equal(directPhoto3.mediaType, "photo");
  assert.equal(directPhoto3.pageTitle, "Direct Photo 3");

  const directRaw = summary.results.find((r) => r.url === "https://cdn.streamhost.example/raw-bonus.mp4");
  assert.equal(directRaw.inspection.kind, "direct_file");
  assert.equal(directRaw.inspection.items[0].fileSize, "15 MB");

  // Verify CSV flattening & TXT media output
  const csvLines = formatResults(summary, "csv").split("\n");
  assert.equal(csvLines.length, 7); // 1 header + 6 extracted file rows
  assert.ok(csvLines[0].startsWith("shared_url,shared_domain,source_kind,gallery_title,item_url,item_title,media_type"));

  const txtLines = formatResults(summary, "txt").split("\n");
  assert.ok(txtLines.includes("https://cdn.streamhost.example/clip1.mp4"));
  assert.ok(txtLines.includes("https://cdn.galleryhost.example/full/photo1.jpg"));
  assert.ok(txtLines.includes("https://cdn.streamhost.example/raw-bonus.mp4"));
});

test("scrapeForums supports --no-deep (deepInspect: false) and discoverThreads", async () => {
  const mockPages = new Map([
    [
      "https://forum.example.com/forums/tools/",
      `<a href="/threads/topic-a.1/">Topic A</a>`,
    ],
    [
      "https://forum.example.com/threads/topic-a.1/",
      `<a href="https://github.com/example/alpha">Alpha</a>`,
    ],
  ]);

  const summary = await scrapeForums({
    urls: ["https://forum.example.com/forums/tools/"],
    domains: ["github.com"],
    discoverThreads: true,
    deepInspect: false,
    delayMs: 0,
    fetcher: async (url) => {
      const html = mockPages.get(url);
      return html
        ? { ok: true, status: 200, finalUrl: url, contentType: "text/html", html }
        : { ok: false, status: 404, finalUrl: url, contentType: "text/html", html: "" };
    },
  });

  assert.equal(summary.pagesScanned, 2);
  assert.equal(summary.uniqueUrlsFound, 1);
  assert.equal(summary.results[0].inspection, undefined);
});

test("formatFetchError and formatHttpError surface cause codes and resolution hints", () => {
  const dnsErr = new TypeError("fetch failed");
  dnsErr.cause = Object.assign(new Error("getaddrinfo ENOTFOUND bad.example"), {
    code: "ENOTFOUND",
    hostname: "bad.example",
  });
  const formattedDns = formatFetchError("https://bad.example/thread", dnsErr);
  assert.match(formattedDns.message, /ENOTFOUND/);
  assert.match(formattedDns.hint, /DNS lookup failed/i);

  const tlsErr = new TypeError("fetch failed");
  tlsErr.cause = Object.assign(new Error("self-signed certificate"), {
    code: "DEPTH_ZERO_SELF_SIGNED_CERT",
  });
  const formattedTls = formatFetchError("https://selfsigned.example/", tlsErr);
  assert.match(formattedTls.message, /DEPTH_ZERO_SELF_SIGNED_CERT/);
  assert.match(formattedTls.hint, /TLS\/SSL/i);

  const http403 = formatHttpError("https://protected.example/", 403);
  assert.match(http403.message, /HTTP 403/);
  assert.match(http403.hint, /Cookie/i);

  const http429 = formatHttpError("https://ratelimited.example/", 429);
  assert.match(http429.hint, /Request Delay/i);
});
