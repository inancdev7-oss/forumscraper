# ForumScraper

A zero-dependency Node.js web app and CLI tool that scans all paginated pages of web forum threads (and optionally discovers threads from forum index pages) to extract shared URLs matching target domain names.

## Features

- **Multi-page pagination crawling:** Follows `rel="next"`, numeric page links, query parameters (`?page=`, `?p=`, `?start=`, `?st=`), and path pagination (`/page-2`, `/page/2`, `/p2`, `-page-2.html`) scoped to each thread.
- **Optional forum index discovery:** Enable **Discover threads** (`--discover-threads`) to crawl forum index pages, collect thread URLs, and scan all pages inside each thread.
- **Thorough URL extraction:** Extracts both `<a href="...">` links and plain-text `http(s)://...` URLs (such as links posted inside `[CODE]` blocks), with optional redirect unwrapping (`?url=...`, `?u=...`, `?target=...`).
- **Domain & subdomain filtering:** Match exact domains or include subdomains (e.g. matching `github.com` also captures `gist.github.com` and `raw.githubusercontent.com` if configured).
- **Web UI + Live Stream + Exports:** Real-time SSE progress log, searchable/filterable results table, and one-click export to **TXT**, **CSV**, and **JSON**.
- **Zero external dependencies:** Runs directly on Node.js 18+.

## Quick Start (Web UI)

```bash
npm start
```

Open `http://127.0.0.1:3737` in your browser.

## CLI Usage

```bash
node cli.js --urls "https://forum.example.com/threads/demo.123/" --domains "github.com,mega.nz" --max-pages 50 --format csv --out results.csv
```

Run `node cli.js --help` for all CLI flags.

## Running Tests

```bash
npm test
```
