import { type APIRequestContext, test as base, expect } from "@playwright/test";
import { PACK_PROFILE, type PackProfile } from "./packProfile";

export { expect };

const verifiedOrigins = new Map<string, Promise<void>>();

async function verifyServedPackProfile(
  request: APIRequestContext,
  origin: string,
): Promise<void> {
  const existing = verifiedOrigins.get(origin);
  if (existing) return existing;

  const check = (async () => {
    const res = await request.get(`${origin}/packs/index.json`);
    expect(
      res.status(),
      `Expected ${origin}/packs/index.json to return HTTP 200`,
    ).toBe(200);
    const index = (await res.json()) as {
      profile?: PackProfile;
      levels?: Array<{ level: string; profile?: PackProfile }>;
    };
    const servedProfile =
      index.profile ??
      index.levels?.find((entry) => entry.level === "n4")?.profile;
    expect(
      servedProfile,
      `Served ${origin}/packs/index.json profile must match PACK_PROFILE="${PACK_PROFILE}"`,
    ).toBe(PACK_PROFILE);
  })().catch((error) => {
    verifiedOrigins.delete(origin);
    throw error;
  });

  verifiedOrigins.set(origin, check);
  return check;
}

export const test = base.extend<{ anonymous: undefined }>({
  anonymous: [
    async ({ page, context, request, baseURL }, use) => {
      const errors: string[] = [];
      if (!baseURL) throw new Error("Playwright baseURL is required");
      const origin = new URL(baseURL).origin;
      await verifyServedPackProfile(request, origin);
      page.on("pageerror", (error) =>
        errors.push(`pageerror: ${error.message}`),
      );
      page.on("console", (message) => {
        if (message.type() === "error")
          errors.push(`console: ${message.text()}`);
      });
      await context.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin || url.pathname.startsWith("/api/")) {
          errors.push(`Unexpected request: ${url.origin}${url.pathname}`);
          await route.abort();
        } else {
          await route.continue();
        }
      });
      await use(undefined);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});
