import { expect, test } from "./fixtures";
import { PACK_PROFILE, type PackProfile, isPersonalStudy } from "./packProfile";

type PackIndex = {
  profile?: PackProfile;
  levels: Array<{
    level: string;
    version: string;
    path: string;
    profile?: PackProfile;
  }>;
};

type PackManifest = {
  profile?: PackProfile;
  counts: { vocabulary: number };
};

const OPEN_SAMPLE_N4 = { count: 4, firstWord: "準備" } as const;
const OPEN_SAMPLE_N3 = { count: 4, firstWord: "確認" } as const;
const PERSONAL_N4 = { count: 1182, firstWord: "見ます" } as const;

test("N4 is selected and N3 reflects the built pack", async ({
  page,
  baseURL,
}) => {
  const indexRes = await page.request.get("/packs/index.json");
  expect(indexRes.status()).toBe(200);
  const packIndex = (await indexRes.json()) as PackIndex;
  const n4Entry = packIndex.levels.find((e) => e.level === "n4");
  expect(n4Entry).toBeDefined();
  if (!n4Entry) return;

  const n4ManifestRes = await page.request.get(
    `/packs/${n4Entry.path}/manifest.json`,
  );
  expect(n4ManifestRes.status()).toBe(200);
  const n4Manifest = (await n4ManifestRes.json()) as PackManifest;
  const profile: PackProfile =
    packIndex.profile ?? n4Entry.profile ?? n4Manifest.profile ?? "public-open";
  expect(profile).toBe(PACK_PROFILE);

  const expectedN4 =
    profile === "personal-study" ? PERSONAL_N4 : OPEN_SAMPLE_N4;
  expect(n4Manifest.counts.vocabulary).toBe(expectedN4.count);
  const expectedN4Position = `1 / ${expectedN4.count}`;

  expect((await page.goto("/tu-vung"))?.status()).toBe(200);
  const n4 = page.getByRole("button", { name: "N4", exact: true });
  const position = page.locator('[data-ocid="vocabulary.position"]');
  const card = page.locator('[data-ocid="flashcard.card"]');
  await expect(n4).toHaveAttribute("aria-pressed", "true");
  await expect(position).toHaveText(expectedN4Position);
  await expect(card).toContainText(expectedN4.firstWord);

  const n3Entry = packIndex.levels.find((e) => e.level === "n3");

  if (!isPersonalStudy) {
    expect(n3Entry).toBeDefined();
  }

  if (!n3Entry) {
    const n3 = page.getByRole("button", { name: "N3, Sắp ra mắt" });
    await expect(n3).toBeDisabled();
    await expect(n3).toContainText("Sắp ra mắt");
    return;
  }

  const manifestRes = await page.request.get(
    `/packs/${n3Entry.path}/manifest.json`,
  );
  expect(manifestRes.status()).toBe(200);
  const manifest = (await manifestRes.json()) as PackManifest;
  const n3VocabCount = manifest.counts.vocabulary;
  if (profile === "public-open") {
    expect(n3VocabCount).toBe(OPEN_SAMPLE_N3.count);
  }

  const n3 = page.getByRole("button", { name: "N3", exact: true });
  await expect(n3).toBeEnabled();
  await n3.click();
  await expect(n3).toHaveAttribute("aria-pressed", "true");
  await expect(position).toHaveText(`1 / ${n3VocabCount}`);
  if (profile === "public-open") {
    await expect(card).toContainText(OPEN_SAMPLE_N3.firstWord);
  }
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open("luyen-jlpt");
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        return new Promise<unknown>((resolve, reject) => {
          const request = db
            .transaction("settings")
            .objectStore("settings")
            .get("level");
          request.onsuccess = () => {
            db.close();
            resolve(request.result?.value);
          };
          request.onerror = () => {
            db.close();
            reject(request.error);
          };
        });
      }),
    )
    .toBe("n3");
  expect((await page.reload())?.status()).toBe(200);
  await expect(n3).toHaveAttribute("aria-pressed", "true");
  await expect(position).toHaveText(`1 / ${n3VocabCount}`);

  if (!baseURL) throw new Error("Playwright baseURL is required");
  await page.route(
    new URL("/packs/index.json", baseURL).href,
    async (route) => {
      const response = await route.fetch();
      const index = await response.json();
      index.levels = index.levels.filter(
        (entry: { level: string }) => entry.level !== "n3",
      );
      await route.fulfill({ response, json: index });
    },
  );
  expect((await page.reload())?.status()).toBe(200);
  await expect(n4).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("button", { name: "N3, Sắp ra mắt" }),
  ).toBeDisabled();
  await expect(position).toHaveText(expectedN4Position);
});

test("personal-study N4 pack exposes all 1,182 Minna vocabulary cards", async ({
  page,
}) => {
  test.skip(
    !isPersonalStudy,
    "Runs only when testing a personal-study build (PACK_PROFILE=personal-study)",
  );
  const indexRes = await page.request.get("/packs/index.json");
  expect(indexRes.status()).toBe(200);
  const packIndex = (await indexRes.json()) as PackIndex;
  expect(packIndex.profile).toBe("personal-study");

  expect((await page.goto("/tu-vung"))?.status()).toBe(200);
  await expect(page.locator('[data-ocid="vocabulary.position"]')).toHaveText(
    `1 / ${PERSONAL_N4.count}`,
  );
  await expect(page.locator('[data-ocid="flashcard.card"]')).toContainText(
    PERSONAL_N4.firstWord,
  );
});
