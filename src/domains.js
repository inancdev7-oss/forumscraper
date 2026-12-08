/**
 * Parse a comma, semicolon, newline, or whitespace separated domain list.
 * Accepts bare domains (github.com) or full URLs (https://github.com/user).
 */
export function parseDomainList(input) {
  if (!input) return [];
  const items = Array.isArray(input)
    ? input
    : String(input).split(/[\s,;]+/);

  const normalized = new Set();
  for (const raw of items) {
    const trimmed = String(raw || "").trim().toLowerCase();
    if (!trimmed) continue;

    let hostname = trimmed;
    if (trimmed.includes("://") || trimmed.includes("/")) {
      try {
        const parsed = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
        hostname = parsed.hostname.toLowerCase();
      } catch {
        continue;
      }
    }

    hostname = hostname.replace(/^\*\./, "").replace(/\.+$/, "");
    if (hostname && /^[a-z0-9.-]+$/.test(hostname)) {
      normalized.add(hostname);
    }
  }

  return [...normalized];
}

/**
 * Return the matched target domain if urlString belongs to one of targetDomains, else null.
 */
export function matchUrlDomain(urlString, targetDomains, { includeSubdomains = true } = {}) {
  if (!targetDomains || targetDomains.length === 0) return null;

  let hostname;
  try {
    hostname = new URL(urlString).hostname.toLowerCase();
  } catch {
    return null;
  }

  const hostNoWww = hostname.startsWith("www.") ? hostname.slice(4) : hostname;

  for (const domain of targetDomains) {
    const targetNoWww = domain.startsWith("www.") ? domain.slice(4) : domain;

    if (hostname === domain || hostNoWww === targetNoWww) {
      return domain;
    }

    if (includeSubdomains && (hostname.endsWith(`.${domain}`) || hostNoWww.endsWith(`.${targetNoWww}`))) {
      return domain;
    }
  }

  return null;
}
