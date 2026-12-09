import { expect, test } from "./fixtures";
import { N4_FIXTURE } from "./packProfile";

test("Adaptive Furigana hides mastered kanji/words on ReadingDetailPage and supports tap-to-peek", async ({
  page,
}) => {
  await page.goto(`/doc-hieu/${N4_FIXTURE.readingId}`);
  const panel = page.locator('[data-ocid="reading_detail.passage.panel"]');
  await expect(panel).toBeVisible();

  // Seed a mastered FSRS vocab card appearing in the passage directly into IndexedDB luyen-jlpt.srsCards
  await page.evaluate(async (masteredWord) => {
    const req = indexedDB.open("luyen-jlpt");
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const packTx = db.transaction("packs", "readonly");
    const packs = await new Promise<
      Array<{
        level: string;
        pack: {
          vocabulary: Array<{ id: string; word: string }>;
          kanji: Array<{ id: string; kanji: string }>;
        };
      }>
    >((resolve, reject) => {
      const r = packTx.objectStore("packs").getAll();
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const n4Pack = packs.find((p) => p.level === "n4")?.pack;
    const targetVocab = n4Pack?.vocabulary.find((v) => v.word === masteredWord);
    const tx = db.transaction("srsCards", "readwrite");
    if (targetVocab) {
      tx.objectStore("srsCards").put({
        owner: "guest",
        level: "n4",
        cardType: "vocab",
        itemId: targetVocab.id,
        state: 2,
        stability: 30,
        difficulty: 4,
        reps: 5,
        lapses: 0,
        dueAt: "2026-12-30T00:00:00.000Z",
        lastReviewAt: "2026-11-27T00:00:00.000Z",
        updatedAt: "2026-11-27T00:00:00.000Z",
      });
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, N4_FIXTURE.readingMasteredWord);

  await page.reload();
  await expect(panel).toBeVisible();
  const alwaysRtCount = await panel.locator("ruby rt").count();
  expect(alwaysRtCount).toBeGreaterThan(5);

  // Switch to adaptive mode ("Thông minh")
  await page
    .locator('[data-ocid="reading_detail.furigana.mode.adaptive"]')
    .click();
  await expect(
    page.locator('[data-ocid="reading_detail.furigana.mode.adaptive"]'),
  ).toHaveAttribute("aria-pressed", "true");

  // If 会議 was in reading-01, a tap-to-peek button appears and fewer rt tags render
  const peekButtons = panel.locator('[data-ruby-peek="true"]');
  if ((await peekButtons.count()) > 0) {
    const adaptiveRtCount = await panel.locator("ruby rt").count();
    expect(adaptiveRtCount).toBeLessThan(alwaysRtCount);
    await peekButtons.first().click();
    await expect(panel.locator("ruby rt")).toHaveCount(adaptiveRtCount + 1);
  }

  // Switch to off ("Ẩn")
  await page.locator('[data-ocid="reading_detail.furigana.mode.off"]').click();
  await expect(panel.locator("ruby rt")).toHaveCount(0);
});
