const EXACT_SUPABASE_ORIGIN_RE = /^https:\/\/[a-z0-9]{20}\.supabase\.co$/;

function parseDirectives(csp: string): Map<string, string[]> {
  const directives = new Map<string, string[]>();
  for (const part of csp.split(";")) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const [name, ...values] = tokens;
    if (!name) continue;
    directives.set(name.toLowerCase(), values);
  }
  return directives;
}

export function validateTauriCspConfig(
  csp: string,
  options: { releaseSupabaseOrigin?: string },
): string[] {
  const errors: string[] = [];
  if (typeof csp !== "string" || csp.trim().length === 0) {
    return ["CSP must be a non-empty string"];
  }
  if (csp.includes("'unsafe-eval'")) {
    errors.push("CSP must not contain 'unsafe-eval'");
  }
  if (csp.includes("wss://*.supabase.co")) {
    errors.push("CSP must not contain wss://*.supabase.co");
  }

  const directives = parseDirectives(csp);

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

  if (options.releaseSupabaseOrigin !== undefined) {
    const origin = options.releaseSupabaseOrigin.replace(/\/$/, "");
    if (!EXACT_SUPABASE_ORIGIN_RE.test(origin)) {
      errors.push(
        "releaseSupabaseOrigin must pin an exact 20-character Supabase project ref (https://<20-char>.supabase.co)",
      );
    } else {
      if (csp.includes("*.supabase.co")) {
        errors.push(
          "Release CSP must not contain wildcard *.supabase.co; pin exact project ref",
        );
      }
      const connectSrc = directives.get("connect-src") ?? [];
      if (!connectSrc.includes(origin)) {
        errors.push(`Release CSP connect-src must include ${origin}`);
      }
      if (!mediaSrc?.includes(origin)) {
        errors.push(`Release CSP media-src must include ${origin}`);
      }
    }
  }

  return errors;
}
