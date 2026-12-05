import {
  checkMethod,
  type Config,
  corsHeadersFor,
  json,
  upstream,
} from "./http.ts";

const PACK_OBJECT_PATH_RE = new Map<string, RegExp>([
  [
    "audio-n4-exams",
    /^n4\/(?:audio-n4-exams[-/.]|exams\/)[a-z0-9/_.-]{1,100}$/,
  ],
  [
    "audio-n4-vocab",
    /^n4\/(?:audio-n4-vocab[-/.]|vocab\/)[a-z0-9/_.-]{1,100}$/,
  ],
]);
const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SIGNED_URL_TTL_SECONDS = 300;

function isSafeAudioObjectPath(
  packId: string,
  value: unknown,
): value is string {
  const pattern = PACK_OBJECT_PATH_RE.get(packId);
  return (
    pattern !== undefined &&
    typeof value === "string" &&
    !value.includes("..") &&
    !value.includes("//") &&
    pattern.test(value)
  );
}

function buildSignedUrl(baseUrl: string, rawSignedPath: string): string | null {
  if (
    rawSignedPath.startsWith("https://") ||
    rawSignedPath.startsWith("http://")
  ) {
    return rawSignedPath;
  }
  if (rawSignedPath.startsWith("/storage/v1/")) {
    return `${baseUrl}${rawSignedPath}`;
  }
  if (rawSignedPath.startsWith("/")) {
    return `${baseUrl}/storage/v1${rawSignedPath}`;
  }
  return null;
}

export async function signAudioPack(
  request: Request,
  config: Config,
  fetcher = fetch,
): Promise<Response> {
  const methodError = checkMethod(request, config.allowedOrigins);
  if (methodError) return methodError;

  const token = /^Bearer ([^\s,]{1,8192})$/i.exec(
    request.headers.get("authorization") ?? "",
  )?.[1];
  const respond = (data: unknown, status: number, privateNoStore = false) => {
    if (!privateNoStore) {
      return json(data, status, request, config.allowedOrigins);
    }
    const headers = {
      ...corsHeadersFor(request, config.allowedOrigins),
      "cache-control": "private, no-store",
    };
    return Response.json(data, { status, headers });
  };

  if (!token) return respond({ error: "unauthorized" }, 401);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return respond({ error: "invalid_request" }, 400);
  }
  const packId = (body as { packId?: unknown } | null)?.packId;
  const objectPath = (body as { objectPath?: unknown } | null)?.objectPath;
  if (
    typeof packId !== "string" ||
    !isSafeAudioObjectPath(packId, objectPath)
  ) {
    return respond({ error: "invalid_request" }, 400);
  }

  try {
    const verified = await upstream(
      fetcher,
      `${config.url}/auth/v1/user`,
      config.anonKey,
      "GET",
      token,
    );
    if (verified.status === 401 || verified.status === 403) {
      return respond({ error: "unauthorized" }, 401);
    }
    if (!verified.ok) return respond({ error: "sign_failed" }, 503);

    const user = await verified.json();
    if (
      user?.role !== "authenticated" ||
      user.is_anonymous === true ||
      typeof user.id !== "string" ||
      !UUID_RE.test(user.id)
    ) {
      return respond({ error: "unauthorized" }, 401);
    }
    if (
      typeof user.email_confirmed_at !== "string" ||
      user.email_confirmed_at.length === 0
    ) {
      return respond({ error: "email_not_confirmed" }, 403);
    }

    const quotaRes = await upstream(
      fetcher,
      `${config.url}/rest/v1/rpc/consume_audio_sign_quota`,
      config.serviceKey,
      "POST",
      config.serviceKey,
      { p_user_id: user.id },
    );
    if (!quotaRes.ok) return respond({ error: "sign_failed" }, 503);
    const quotaRows = await quotaRes.json();
    const quota = Array.isArray(quotaRows) ? quotaRows[0] : quotaRows;
    if (quota?.allowed !== true) {
      return respond({ error: "rate_limited" }, 429);
    }

    const signRes = await upstream(
      fetcher,
      `${config.url}/storage/v1/object/sign/audio-packs/${objectPath}`,
      config.serviceKey,
      "POST",
      config.serviceKey,
      { expiresIn: SIGNED_URL_TTL_SECONDS },
    );
    if (!signRes.ok) return respond({ error: "sign_failed" }, 503);
    const signed = await signRes.json();
    const rawSignedPath =
      typeof signed?.signedURL === "string"
        ? signed.signedURL
        : typeof signed?.signedUrl === "string"
          ? signed.signedUrl
          : null;
    const signedUrl = rawSignedPath
      ? buildSignedUrl(config.url, rawSignedPath)
      : null;
    if (!signedUrl) return respond({ error: "sign_failed" }, 503);

    return respond(
      { signedUrl, expiresIn: SIGNED_URL_TTL_SECONDS },
      200,
      true,
    );
  } catch {
    return respond({ error: "sign_failed" }, 503);
  }
}
