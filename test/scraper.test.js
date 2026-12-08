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

test("scrapeForums crawls all thread pages, deduplicates matches, and supports index discovery", async () => {
  const mockPages = new Map([
    [
      "https://forum.example.com/forums/tools/",
      `
        <a href="/threads/topic-a.1/">Topic A</a>
        <a href="/forums/tools/page-2" rel="next">Next</a>
      `,
    ],
    [
      "https://forum.example.com/forums/tools/page-2",
      `
        <a href="/threads/topic-b.2/">Topic B</a>
      `,
    ],
    [
      "https://forum.example.com/threads/topic-a.1/",
      `
        <a href="https://github.com/example/alpha">Alpha Repo</a>
        <a href="https://unrelated.org/ignore">Ignore</a>
        <a href="/threads/topic-a.1/page-2" rel="next">Next</a>
      `,
    ],
    [
      "https://forum.example.com/threads/topic-a.1/page-2",
      `
        <a href="https://github.com/example/alpha">Alpha Mirror</a>
        <p>Code block: https://gist.github.com/user/12345</p>
        <a href="/threads/topic-a.1/">1</a>
      `,
    ],
    [
      "https://forum.example.com/threads/topic-b.2/",
      `
        <a href="/out?url=https%3A%2F%2Fmega.nz%2Ffolder%2Fabc">Mega Pack</a>
      `,
    ],
  ]);

  const mockFetcher = async (url) => {
    const html = mockPages.get(url);
    if (!html) return { ok: false, status: 404, finalUrl: url, html: "" };
    return { ok: true, status: 200, finalUrl: url, html };
  };

  // 1. Thread-only mode on topic-a
  const threadSummary = await scrapeForums({
    urls: ["https://forum.example.com/threads/topic-a.1/"],
    domains: ["github.com"],
    delayMs: 0,
    fetcher: mockFetcher,
  });

  assert.equal(threadSummary.pagesScanned, 2);
  assert.equal(threadSummary.uniqueUrlsFound, 2);
  const alpha = threadSummary.results.find((r) => r.url === "https://github.com/example/alpha");
  assert.equal(alpha.count, 2);
  assert.equal(alpha.foundOnPages.length, 2);
  assert.deepEqual(alpha.anchorTexts, ["Alpha Repo", "Alpha Mirror"]);

  // 2. Discover-threads mode from forum index
  const indexSummary = await scrapeForums({
    urls: ["https://forum.example.com/forums/tools/"],
    domains: ["github.com", "mega.nz"],
    discoverThreads: true,
    delayMs: 0,
    fetcher: mockFetcher,
  });

  assert.equal(indexSummary.pagesScanned, 5);
  assert.equal(indexSummary.uniqueUrlsFound, 3);
  assert.ok(indexSummary.results.some((r) => r.url === "https://mega.nz/folder/abc"));

  // 3. Export formatting checks
  const txt = formatResults(indexSummary, "txt");
  assert.equal(txt.split("\n").length, 3);
  const csv = formatResults(indexSummary, "csv");
  assert.ok(csv.startsWith("url,domain,occurrences,anchor_texts,found_on_pages"));
});
