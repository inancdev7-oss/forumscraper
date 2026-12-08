# ForumScraper

A zero-dependency Node.js web app and CLI tool that scans all paginated pages of web forum threads, follows shared links matching target domains, and inspects each destination page to extract full context for single media/streaming video pages or multi-page galleries.

## Features

- **Multi-page forum crawling:** Follows `rel="next"`, numeric page links, query parameters (`?page=`, `?p=`, `?start=`, `?st=`), and path pagination (`/page-2`, `/page/2`, `/p2`, `-page-2.html`).
- **One-level-deeper media & gallery inspection (enabled by default):**
  - **Single file / streaming video pages:** Extracts page title, description, `<video>`/`<source>`/`.m3u8`/`.mpd`/`.mp4` stream URLs, poster/thumbnail URL, duration, dimensions, file size, author, publish date, tags, OpenGraph/Twitter metadata, and JSON-LD `VideoObject`/`ImageObject` fields.
  - **Paginated gallery / album pages:** Detects multi-file galleries, crawls all paginated gallery pages, visits every individual file page inside the gallery, and extracts full file context for each item.
  - **Direct media links:** Inspects response `Content-Type` and `Content-Length` headers for direct `.mp4`/`.jpg`/archive downloads.
- **Optional forum index discovery:** Enable **Discover threads** (`--discover-threads`) to crawl forum index pages and scan every discovered thread.
- **Web UI + Live SSE Stream + Exports:** Filterable results view and exports to **JSON** (nested `inspection.items`), **CSV** (flattened per-item rows), and **TXT** (extracted media/item URLs).
- **Zero external dependencies:** Runs directly on Node.js 18+.

## Quick Start (Web UI)

```bash
npm start
```

Open `http://127.0.0.1:3737` in your browser.

## CLI Usage

```bash
node cli.js --urls "https://forum.example.com/threads/demo.123/" --domains "streamhost.example,galleryhost.example" --max-pages 50 --format json --out results.json
```

Run `node cli.js --help` for all CLI flags (including `--no-deep`, `--max-gallery-pages`, `--max-gallery-items`).

## Running Tests

```bash
npm test
```
