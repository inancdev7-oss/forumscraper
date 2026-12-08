#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { scrapeForums } from "./src/scraper.js";
import { formatResults } from "./src/export.js";

function printHelp() {
  console.log(`ForumScraper CLI — Scan all pages of forum/thread URLs for shared domain links

Usage:
  node cli.js --urls <url1,url2> --domains <domain1,domain2> [options]

Options:
  --urls <list>         Comma-separated forum or thread URLs
  --urls-file <path>    File containing one forum/thread URL per line
  --domains <list>      Comma-separated target domain names (e.g. github.com,mega.nz)
  --max-pages <n>         Max pages to scan per thread/seed (default: 50)
  --max-threads <n>       Max threads when --discover-threads is enabled (default: 30)
  --max-gallery-pages <n> Max pages to scan per paginated gallery (default: 20)
  --max-gallery-items <n> Max individual file pages to inspect per gallery (default: 100)
  --delay <ms>            Delay between HTTP requests in ms (default: 300)
  --discover-threads      Treat input URLs as forum index pages and crawl discovered threads
  --no-deep               Only extract matching forum URLs without inspecting target pages
  --exact-domain          Match exact domain only (disable subdomain matching)
  --no-plaintext        Only inspect <a href> links, ignore plain-text URLs
  --no-unwrap           Do not unwrap redirect query parameters (?url=...)
  --cookie <string>     Optional Cookie header for authenticated sessions
  --format <type>       Output format: json, csv, or txt (default: json)
  --out <path>          Write output to file instead of stdout
  -h, --help            Show this help message
`);
}

function parseArgs(argv) {
  const args = {
    urls: [],
    domains: [],
    maxPagesPerSeed: 50,
    maxThreads: 30,
    maxGalleryPages: 20,
    maxGalleryItems: 100,
    delayMs: 300,
    discoverThreads: false,
    deepInspect: true,
    includeSubdomains: true,
    includePlainTextUrls: true,
    unwrapRedirects: true,
    cookie: "",
    format: "json",
    out: "",
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const next = argv[i + 1];

    if (token === "-h" || token === "--help") {
      args.help = true;
    } else if (token === "--urls" && next) {
      args.urls.push(...next.split(","));
      i += 1;
    } else if (token === "--urls-file" && next) {
      const content = fs.readFileSync(path.resolve(next), "utf8");
      args.urls.push(...content.split(/\r?\n/));
      i += 1;
    } else if (token === "--domains" && next) {
      args.domains.push(...next.split(","));
      i += 1;
    } else if (token === "--max-pages" && next) {
      args.maxPagesPerSeed = Number(next);
      i += 1;
    } else if (token === "--max-threads" && next) {
      args.maxThreads = Number(next);
      i += 1;
    } else if (token === "--max-gallery-pages" && next) {
      args.maxGalleryPages = Number(next);
      i += 1;
    } else if (token === "--max-gallery-items" && next) {
      args.maxGalleryItems = Number(next);
      i += 1;
    } else if (token === "--delay" && next) {
      args.delayMs = Number(next);
      i += 1;
    } else if (token === "--discover-threads") {
      args.discoverThreads = true;
    } else if (token === "--no-deep") {
      args.deepInspect = false;
    } else if (token === "--exact-domain") {
      args.includeSubdomains = false;
    } else if (token === "--no-plaintext") {
      args.includePlainTextUrls = false;
    } else if (token === "--no-unwrap") {
      args.unwrapRedirects = false;
    } else if (token === "--cookie" && next) {
      args.cookie = next;
      i += 1;
    } else if (token === "--format" && next) {
      args.format = next.toLowerCase();
      i += 1;
    } else if (token === "--out" && next) {
      args.out = next;
      i += 1;
    }
  }

  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    process.exit(0);
  }

  try {
    const summary = await scrapeForums({
      ...args,
      onEvent: (ev) => {
        if (ev.type === "status") {
          console.error(`[scan] ${ev.message}`);
        } else if (ev.type === "error") {
          console.error(`[warn] ${ev.message}`);
          if (ev.hint) {
            console.error(`       Hint: ${ev.hint}`);
          }
        }
      },
    });

    const formatted = formatResults(summary, args.format);
    if (args.out) {
      const outPath = path.resolve(args.out);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, formatted, "utf8");
      console.error(
        `Done: scanned ${summary.pagesScanned} pages, found ${summary.uniqueUrlsFound} unique URL(s) -> ${outPath}`
      );
    } else {
      console.log(formatted);
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

main();
