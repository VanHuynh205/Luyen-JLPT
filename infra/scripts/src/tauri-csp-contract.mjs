const EXACT_SUPABASE_ORIGIN_RE = /^https:\/\/[a-z0-9]{20}\.supabase\.co$/;

export const DEFAULT_EXTENSIONS_CATALOG_ORIGIN =
  "https://luyen-jlpt.vanhuynh20050808.workers.dev";

export function normalizeHttpsOrigin(raw, label = "origin") {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new Error(`${label} must be a non-empty HTTPS origin`);
  }
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      throw new Error(`${label} must not contain control characters`);
    }
  }
  const trimmed = raw.trim();
  if (trimmed.includes("*")) {
    throw new Error(`${label} must not contain wildcards`);
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${label} must be a valid HTTPS origin`);
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    !parsed.hostname ||
    parsed.hostname.includes("*")
  ) {
    throw new Error(
      `${label} must be a bare HTTPS origin without path, query, hash, or credentials`,
    );
  }
  return parsed.origin;
}

function parseDirectives(csp) {
  const directives = new Map();
  const duplicates = [];
  for (const part of csp.split(";")) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const [name, ...values] = tokens;
    if (!name) continue;
    const key = name.toLowerCase();
    if (directives.has(key) && !duplicates.includes(key)) {
      duplicates.push(key);
    }
    directives.set(key, values);
  }
  return { directives, duplicates };
}

export function validateTauriCspConfig(csp, options = {}) {
  const errors = [];
  if (typeof csp !== "string" || csp.trim().length === 0) {
    return ["CSP must be a non-empty string"];
  }
  if (csp.includes("'unsafe-eval'")) {
    errors.push("CSP must not contain 'unsafe-eval'");
  }
  if (csp.includes("wss://*.supabase.co")) {
    errors.push("CSP must not contain wss://*.supabase.co");
  }

  const { directives, duplicates } = parseDirectives(csp);
  for (const dup of duplicates) {
    errors.push(`CSP must not contain duplicate directive "${dup}"`);
  }

  const connectSrc = directives.get("connect-src");
  if (!connectSrc) {
    errors.push("CSP missing connect-src directive");
  } else {
    for (const token of connectSrc) {
      if (!token.includes("*")) continue;
      if (
        options.releaseSupabaseOrigin === undefined &&
        token === "https://*.supabase.co"
      ) {
        continue;
      }
      errors.push(`CSP connect-src must not contain wildcard ${token}`);
    }
  }

  const scriptSrc = directives.get("script-src");
  if (!scriptSrc) {
    errors.push("CSP missing script-src directive");
  } else if (scriptSrc.includes("*")) {
    errors.push("CSP script-src must not contain wildcard *");
  }

  const mediaSrc = directives.get("media-src");
  if (!mediaSrc) {
    errors.push("CSP missing media-src directive");
  } else {
    if (mediaSrc.includes("*")) {
      errors.push("CSP media-src must not contain wildcard *");
    }
    if (!mediaSrc.includes("'self'") || !mediaSrc.includes("blob:")) {
      errors.push("CSP media-src must include 'self' and blob:");
    }
  }

  const workerSrc = directives.get("worker-src");
  if (!workerSrc || !workerSrc.includes("'self'")) {
    errors.push("CSP must include worker-src 'self'");
  } else if (workerSrc.includes("*")) {
    errors.push("CSP worker-src must not contain wildcard *");
  }

  let normalizedReleaseSupabaseOrigin;
  if (options.releaseSupabaseOrigin !== undefined) {
    const origin = options.releaseSupabaseOrigin.replace(/\/$/, "");
    if (!EXACT_SUPABASE_ORIGIN_RE.test(origin)) {
      errors.push(
        "releaseSupabaseOrigin must pin an exact 20-character Supabase project ref (https://<20-char>.supabase.co)",
      );
    } else {
      normalizedReleaseSupabaseOrigin = origin;
      if (csp.includes("*.supabase.co")) {
        errors.push(
          "Release CSP must not contain wildcard *.supabase.co; pin exact project ref",
        );
      }
      if (!connectSrc?.includes(origin)) {
        errors.push(`Release CSP connect-src must include ${origin}`);
      }
      if (!mediaSrc?.includes(origin)) {
        errors.push(`Release CSP media-src must include ${origin}`);
      }
    }
  }

  if (
    options.extensionsCatalogOrigin !== undefined ||
    options.platform !== undefined
  ) {
    if (
      options.platform !== undefined &&
      options.platform !== "desktop" &&
      options.platform !== "mobile"
    ) {
      errors.push(`Unsupported Tauri platform: ${options.platform}`);
    }

    let catalogOrigin;
    try {
      catalogOrigin = normalizeHttpsOrigin(
        options.extensionsCatalogOrigin ?? DEFAULT_EXTENSIONS_CATALOG_ORIGIN,
        "extensionsCatalogOrigin",
      );
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }

    if (connectSrc && catalogOrigin) {
      if (!connectSrc.includes(catalogOrigin)) {
        errors.push(`CSP connect-src must include ${catalogOrigin}`);
      }

      const requiredIpcTokens =
        options.platform === "desktop"
          ? ["'self'", "ipc:", "http://ipc.localhost"]
          : options.platform === "mobile"
            ? ["'self'", "ipc:", "https://ipc.localhost"]
            : [];

      for (const token of requiredIpcTokens) {
        if (!connectSrc.includes(token)) {
          errors.push(`CSP connect-src must include ${token}`);
        }
      }

      const allowedTokens = new Set([
        "'self'",
        "blob:",
        "ipc:",
        ...(options.platform === "desktop"
          ? ["http://ipc.localhost"]
          : options.platform === "mobile"
            ? ["https://ipc.localhost"]
            : ["http://ipc.localhost", "https://ipc.localhost"]),
        ...(options.allowDevWs === true ? ["ws://localhost:5173"] : []),
        normalizedReleaseSupabaseOrigin ?? "https://*.supabase.co",
        catalogOrigin,
      ]);

      for (const token of connectSrc) {
        if (!allowedTokens.has(token)) {
          errors.push(`CSP connect-src contains unexpected source: ${token}`);
        }
      }
    }
  }

  return errors;
}

export function buildReleaseTauriCsp(options) {
  const {
    baseCsp,
    releaseSupabaseOrigin,
    extensionsCatalogOrigin = DEFAULT_EXTENSIONS_CATALOG_ORIGIN,
    platform,
  } = options;
  if (typeof baseCsp !== "string" || baseCsp.trim().length === 0) {
    throw new Error("baseCsp must be a non-empty string");
  }
  const { duplicates } = parseDirectives(baseCsp);
  if (duplicates.length > 0) {
    throw new Error(
      `CSP must not contain duplicate directive "${duplicates[0]}"`,
    );
  }
  const normalizedSupabase = String(releaseSupabaseOrigin ?? "").replace(
    /\/$/,
    "",
  );
  if (!EXACT_SUPABASE_ORIGIN_RE.test(normalizedSupabase)) {
    throw new Error(
      "releaseSupabaseOrigin must pin an exact 20-character Supabase project ref (https://<20-char>.supabase.co)",
    );
  }
  const normalizedCatalog = normalizeHttpsOrigin(
    extensionsCatalogOrigin,
    "extensionsCatalogOrigin",
  );

  const rebuilt = [];
  for (const part of baseCsp.split(";")) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const [name, ...values] = tokens;
    const lower = name.toLowerCase();
    if (lower === "connect-src") {
      const next = values.map((token) => {
        if (token === "https://*.supabase.co") return normalizedSupabase;
        if (token === DEFAULT_EXTENSIONS_CATALOG_ORIGIN)
          return normalizedCatalog;
        return token;
      });
      rebuilt.push(`${name} ${next.join(" ")}`);
    } else if (lower === "media-src") {
      const next = values.map((token) =>
        token === "https://*.supabase.co" ? normalizedSupabase : token,
      );
      rebuilt.push(`${name} ${next.join(" ")}`);
    } else {
      rebuilt.push(`${name} ${values.join(" ")}`);
    }
  }

  const builtCsp = rebuilt.join("; ");
  const errors = validateTauriCspConfig(builtCsp, {
    releaseSupabaseOrigin: normalizedSupabase,
    extensionsCatalogOrigin: normalizedCatalog,
    platform,
  });
  if (errors.length > 0) {
    throw new Error(`Invalid built Tauri release CSP: ${errors.join("; ")}`);
  }
  return builtCsp;
}
