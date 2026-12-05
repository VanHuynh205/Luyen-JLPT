import type {
  ExtensionPackEntry,
  InstalledExtensionMeta,
} from "@/core/extensions/types";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  ExtensionPackManagerCard,
  canDownloadExtensionPack,
  formatMegabytes,
} from "./ExtensionPackManagerCard";

vi.mock("@/adapters/auth/session", () => ({
  useAuth: () => ({ session: null }),
}));

const AUDIO_PACK: ExtensionPackEntry = {
  id: "audio-n4-exams",
  version: "1.0.0",
  level: "n4",
  access: "private-signed",
  url: "https://cdn.luyenjlpt.vn/extensions/audio-n4-exams-1.0.0.tar",
  sha256: "a".repeat(64),
  sizeBytes: 18_500_000,
  uncompressedSizeBytes: 18_500_000,
  format: "tar-opus",
  license: "Private Study Group",
  descriptionVi: "Âm thanh nghe hiểu JLPT N4 nén Opus",
};

const INSTALLED_META: InstalledExtensionMeta = {
  packId: "audio-n4-exams",
  version: "1.0.0",
  sha256: "a".repeat(64),
  sizeBytes: 18_500_000,
  installedAt: "2026-11-27T00:00:00Z",
  storageBackend: "dexie",
};

describe("ExtensionPackManagerCard", () => {
  it("shows login/email-confirmation gate for private audio-n4-exams when signed out", () => {
    const html = renderToStaticMarkup(
      <ExtensionPackManagerCard
        initialPacks={[AUDIO_PACK]}
        initialInstalled={[]}
        confirmedEmail={false}
      />,
    );
    expect(html).toContain('data-ocid="account.extensions.card"');
    expect(html).toContain("Đăng nhập và xác nhận email");
    expect(canDownloadExtensionPack(AUDIO_PACK, false)).toBe(false);
    expect(canDownloadExtensionPack(AUDIO_PACK, true)).toBe(true);
  });

  it("shows download button when confirmed and installed/remove state + quota when installed", () => {
    const availableHtml = renderToStaticMarkup(
      <ExtensionPackManagerCard
        initialPacks={[AUDIO_PACK]}
        initialInstalled={[]}
        confirmedEmail
      />,
    );
    expect(availableHtml).toContain("Tải gói");

    const installedHtml = renderToStaticMarkup(
      <ExtensionPackManagerCard
        initialPacks={[AUDIO_PACK]}
        initialInstalled={[INSTALLED_META]}
        initialQuota={{
          usageBytes: 18_500_000,
          quotaBytes: 500_000_000,
          persisted: true,
        }}
        confirmedEmail
      />,
    );
    expect(installedHtml).toContain("Đã tải");
    expect(installedHtml).toContain("Xóa gói");
    expect(installedHtml).toContain(
      `Đã dùng ${formatMegabytes(18_500_000)} MB / ${formatMegabytes(500_000_000)} MB`,
    );
  });
});
