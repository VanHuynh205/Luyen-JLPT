import type {
  ExtensionPackEntry,
  ExtensionPackStore,
  InstalledExtensionMeta,
} from "@/core/extensions/types";
import { MAX_EXTENSION_BYTES } from "@/core/extensions/validate";
import { type ReactElement, type ReactNode, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ExtensionPackManagerCard,
  canDownloadExtensionPack,
  enqueuePackMutation,
  formatMegabytes,
  hasActivePackMutation,
  importLocalExamAudioTar,
} from "./ExtensionPackManagerCard";

const hookHarness = vi.hoisted(() => ({
  active: false,
  cursor: 0,
  states: [] as unknown[],
  refs: [] as Array<{ current: unknown }>,
  effects: [] as Array<() => unknown>,
  cleanups: [] as Array<() => void>,
  runEffects() {
    for (const effect of this.effects) {
      const cleanup = effect();
      if (typeof cleanup === "function") {
        this.cleanups.push(cleanup as () => void);
      }
    }
    this.effects = [];
  },
  reset() {
    for (const cleanup of this.cleanups) {
      cleanup();
    }
    this.active = false;
    this.cursor = 0;
    this.states = [];
    this.refs = [];
    this.effects = [];
    this.cleanups = [];
  },
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const realState = actual.useState;
  const realRef = actual.useRef;
  const realCallback = actual.useCallback;
  const realEffect = actual.useEffect;
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      if (!hookHarness.active) return realState(initial);
      const idx = hookHarness.cursor++;
      if (!(idx in hookHarness.states)) {
        hookHarness.states[idx] =
          typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        hookHarness.states[idx] =
          typeof next === "function"
            ? (next as (prev: T) => T)(hookHarness.states[idx] as T)
            : next;
      };
      return [hookHarness.states[idx] as T, setState] as const;
    },
    useRef: <T,>(initial: T) => {
      if (!hookHarness.active) return realRef(initial);
      const idx = hookHarness.cursor++;
      if (!hookHarness.refs[idx]) {
        hookHarness.refs[idx] = { current: initial };
      }
      return hookHarness.refs[idx] as { current: T };
    },
    useCallback: <T extends (...args: never[]) => unknown>(
      fn: T,
      deps: readonly unknown[],
    ) => {
      if (!hookHarness.active) return realCallback(fn, deps);
      return fn;
    },
    useEffect: (...args: Parameters<typeof realEffect>) => {
      if (!hookHarness.active) return realEffect(...args);
      hookHarness.effects.push(args[0]);
    },
  };
});

function oggCrc32(bytes: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    crc = (crc ^ ((bytes[i] ?? 0) << 24)) >>> 0;
    for (let bit = 0; bit < 8; bit += 1) {
      crc =
        (crc & 0x80000000) !== 0
          ? ((crc << 1) ^ 0x04c11db7) >>> 0
          : (crc << 1) >>> 0;
    }
  }
  return crc >>> 0;
}

function buildOggPage(
  flags: number,
  sequence: number,
  payload: Uint8Array,
  granule = 0,
): Uint8Array {
  const page = new Uint8Array(28 + payload.byteLength);
  page.set([0x4f, 0x67, 0x67, 0x53, 0x00, flags], 0);
  new DataView(page.buffer, page.byteOffset, page.byteLength).setBigUint64(
    6,
    BigInt(granule),
    true,
  );
  page[14] = 1; // stream serial = 1 LE
  page[18] = sequence & 0xff;
  page[26] = 1; // pageSegments = 1
  page[27] = payload.byteLength;
  page.set(payload, 28);
  const crc = oggCrc32(page);
  page[22] = crc & 0xff;
  page[23] = (crc >>> 8) & 0xff;
  page[24] = (crc >>> 16) & 0xff;
  page[25] = (crc >>> 24) & 0xff;
  return page;
}

function buildValidOpusClip(): Uint8Array<ArrayBuffer> {
  const opusHead = new Uint8Array(19);
  opusHead.set(new TextEncoder().encode("OpusHead"), 0);
  opusHead[8] = 1; // version
  opusHead[9] = 1; // channels
  opusHead[10] = 0x38; // pre-skip 312 LE
  opusHead[11] = 0x01;
  opusHead[12] = 0x80; // 48000 Hz LE
  opusHead[13] = 0xbb;

  const opusTags = new Uint8Array(16);
  opusTags.set(new TextEncoder().encode("OpusTags"), 0);

  const silenceFrame = new Uint8Array([0xf8, 0xff, 0xfe]);

  const pages = [
    buildOggPage(0x02, 0, opusHead),
    buildOggPage(0x00, 1, opusTags),
    buildOggPage(0x04, 2, silenceFrame, 960),
  ];
  const total = pages.reduce((acc, p) => acc + p.byteLength, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const p of pages) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

function buildExamTar(examId: string): Uint8Array<ArrayBuffer> {
  const files = [
    {
      name: "manifest.json",
      bytes: new TextEncoder().encode(
        JSON.stringify({
          packId: "audio-n4-exams",
          version: "1.2.0",
          codec: "opus",
        }),
      ),
    },
    {
      name: `${examId}/full.opus`,
      bytes: buildValidOpusClip(),
    },
  ];
  const chunks: Uint8Array[] = [];
  for (const file of files) {
    const header = new Uint8Array(512);
    header.set(new TextEncoder().encode(file.name), 0);
    header.set(new TextEncoder().encode("0000644\0"), 100);
    header.set(new TextEncoder().encode("0000000\0"), 108);
    header.set(new TextEncoder().encode("0000000\0"), 116);
    header.set(
      new TextEncoder().encode(
        `${file.bytes.byteLength.toString(8).padStart(11, "0")}\0`,
      ),
      124,
    );
    header.set(new TextEncoder().encode("00000000000\0"), 136);
    header.fill(0x20, 148, 156);
    header[156] = 48;
    header.set(new TextEncoder().encode("ustar\0"), 257);
    header.set(new TextEncoder().encode("00"), 263);
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i] ?? 0;
    header.set(
      new TextEncoder().encode(`${sum.toString(8).padStart(6, "0")}\0 `),
      148,
    );
    chunks.push(header, file.bytes);
    const pad = (512 - (file.bytes.byteLength % 512)) % 512;
    if (pad > 0) chunks.push(new Uint8Array(pad));
  }
  chunks.push(new Uint8Array(1024));
  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function findElementByOcid(
  node: ReactNode,
  ocid: string,
): ReactElement<Record<string, unknown>> | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElementByOcid(child, ocid);
      if (found) return found;
    }
    return null;
  }
  if (isValidElement(node)) {
    const props = node.props as Record<string, unknown>;
    if (props["data-ocid"] === ocid) {
      return node as ReactElement<Record<string, unknown>>;
    }
    return findElementByOcid(props.children as ReactNode, ocid);
  }
  return null;
}

function collectText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join("");
  if (isValidElement(node)) {
    return collectText((node.props as { children?: ReactNode }).children);
  }
  return "";
}

vi.mock("@/adapters/auth/session", () => ({
  useAuth: () => ({ session: null }),
}));

const capturedButtons = new Map<string, () => void>();

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onClick,
    "data-ocid": ocid,
    ...rest
  }: {
    children?: ReactNode;
    onClick?: () => void;
    "data-ocid"?: string;
    [key: string]: unknown;
  }) => {
    if (ocid && onClick) {
      capturedButtons.set(ocid, onClick);
    }
    return (
      <button type="button" data-ocid={ocid} {...rest}>
        {children}
      </button>
    );
  },
}));

beforeEach(() => {
  capturedButtons.clear();
  hookHarness.reset();
});

afterEach(() => {
  hookHarness.reset();
  vi.unstubAllGlobals();
});

const VOCAB_AUDIO_PACK: ExtensionPackEntry = {
  id: "audio-n4-vocab",
  version: "1.0.0",
  level: "n4",
  access: "private-signed",
  url: "https://cdn.luyenjlpt.vn/extensions/audio-n4-vocab-1.0.0.tar",
  sha256: "a".repeat(64),
  sizeBytes: 18_500_000,
  uncompressedSizeBytes: 18_500_000,
  format: "tar-opus",
  license: "CC-BY-4.0",
  descriptionVi: "Âm thanh từ vựng JLPT N4 nén Opus",
};

const EXAM_AUDIO_PACK_PRIVATE: ExtensionPackEntry = {
  id: "audio-n4-exams",
  version: "1.0.0",
  level: "n4",
  access: "private-signed",
  url: "https://cdn.luyenjlpt.vn/extensions/audio-n4-exams-1.0.0.tar",
  sha256: "a".repeat(64),
  sizeBytes: 18_500_000,
  uncompressedSizeBytes: 18_500_000,
  format: "tar-opus",
  license: "Personal-Study-Only",
  descriptionVi: "Âm thanh nghe hiểu JLPT N4 nén Opus",
};

const INSTALLED_META: InstalledExtensionMeta = {
  packId: "audio-n4-vocab",
  version: "1.0.0",
  sha256: "a".repeat(64),
  sizeBytes: 18_500_000,
  installedAt: "2026-11-27T00:00:00Z",
  storageBackend: "dexie",
};

function makeStore(
  overrides: Partial<ExtensionPackStore> & {
    installLocalTarPack?: (
      packId: "audio-n4-exams",
      bytes: Uint8Array<ArrayBuffer>,
    ) => Promise<InstalledExtensionMeta>;
  } = {},
): ExtensionPackStore {
  return {
    listInstalled: vi.fn(async () => []),
    getMeta: vi.fn(async () => null),
    getEntryBlob: vi.fn(async () => null),
    getEntryJson: vi.fn(async () => null),
    installPack: vi.fn(),
    removePack: vi.fn(async () => undefined),
    estimateQuota: vi.fn(async () => ({
      usageBytes: 0,
      quotaBytes: 500_000_000,
      persisted: true,
    })),
    ...overrides,
  };
}

describe("ExtensionPackManagerCard", () => {
  it("shows login/email-confirmation gate for private audio-n4-vocab when signed out", () => {
    const html = renderToStaticMarkup(
      <ExtensionPackManagerCard
        initialPacks={[VOCAB_AUDIO_PACK]}
        initialInstalled={[]}
        confirmedEmail={false}
      />,
    );
    expect(html).toContain('data-ocid="account.extensions.card"');
    expect(html).toContain("Đăng nhập và xác nhận email");
    expect(canDownloadExtensionPack(VOCAB_AUDIO_PACK, false)).toBe(false);
    expect(canDownloadExtensionPack(VOCAB_AUDIO_PACK, true)).toBe(true);
  });

  it("blocks private-signed and non-loopback HTTPS downloads of audio-n4-exams while allowing loopback public catalog", () => {
    expect(canDownloadExtensionPack(EXAM_AUDIO_PACK_PRIVATE, true, true)).toBe(
      false,
    );
    expect(
      canDownloadExtensionPack(
        {
          ...EXAM_AUDIO_PACK_PRIVATE,
          access: "public",
          url: "https://cdn.luyenjlpt.vn/extensions/audio-n4-exams-1.0.0.tar",
        },
        true,
        true,
      ),
    ).toBe(false);
    expect(
      canDownloadExtensionPack(
        {
          ...EXAM_AUDIO_PACK_PRIVATE,
          access: "public",
          url: "http://127.0.0.1:4173/packs/audio-n4-exams-1.0.0.tar",
        },
        false,
        true,
      ),
    ).toBe(true);
    expect(
      canDownloadExtensionPack(
        {
          ...EXAM_AUDIO_PACK_PRIVATE,
          access: "public",
          url: "http://127.0.0.1:4173/packs/audio-n4-exams-1.0.0.tar",
        },
        false,
        false,
      ),
    ).toBe(false);

    const html = renderToStaticMarkup(
      <ExtensionPackManagerCard
        initialPacks={[EXAM_AUDIO_PACK_PRIVATE]}
        initialInstalled={[]}
        confirmedEmail={true}
      />,
    );
    expect(html).toContain("Gói audio-n4-exams chỉ hỗ trợ nạp cục bộ");
    expect(html).not.toContain("Đăng nhập và xác nhận email để tải gói này.");
  });

  it("shows download button when confirmed and installed/remove state + quota when installed", () => {
    const availableHtml = renderToStaticMarkup(
      <ExtensionPackManagerCard
        initialPacks={[VOCAB_AUDIO_PACK]}
        initialInstalled={[]}
        confirmedEmail
      />,
    );
    expect(availableHtml).toContain("Tải gói");

    const installedHtml = renderToStaticMarkup(
      <ExtensionPackManagerCard
        initialPacks={[VOCAB_AUDIO_PACK]}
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

  it("hides local .tar picker when store.installLocalTarPack is unavailable and renders/imports when available", async () => {
    const noLocalTarStore = makeStore();
    const hiddenHtml = renderToStaticMarkup(
      <ExtensionPackManagerCard
        store={noLocalTarStore}
        initialPacks={[]}
        initialInstalled={[]}
      />,
    );
    expect(hiddenHtml).not.toContain(
      'data-ocid="account.extensions.import_tar.audio-n4-exams"',
    );

    const installed: InstalledExtensionMeta[] = [];
    const installLocalTarPack = vi.fn(
      async (packId: "audio-n4-exams", bytes: Uint8Array<ArrayBuffer>) => {
        const meta: InstalledExtensionMeta = {
          packId,
          version: "1.0.0",
          sha256: "b".repeat(64),
          sizeBytes: bytes.byteLength,
          installedAt: "2026-12-08T00:00:00Z",
          storageBackend: "dexie",
        };
        installed.push(meta);
        return meta;
      },
    );

    const store = makeStore({
      listInstalled: vi.fn(async () => installed),
      getMeta: vi.fn(async () => installed[0] ?? null),
      installLocalTarPack,
    });

    const visibleHtml = renderToStaticMarkup(
      <ExtensionPackManagerCard
        store={store}
        initialPacks={[]}
        initialInstalled={[]}
      />,
    );
    expect(visibleHtml).toContain(
      'data-ocid="account.extensions.import_tar.audio-n4-exams"',
    );
    expect(visibleHtml).toContain('accept=".tar"');

    const payload = buildExamTar("n4-2024-07");
    const fakeFile = {
      name: "audio-n4-exams-1.0.0.tar",
      size: payload.byteLength,
      arrayBuffer: async () => payload.buffer.slice(0),
    };

    const meta = await importLocalExamAudioTar(fakeFile, store);
    expect(installLocalTarPack).toHaveBeenCalledTimes(1);
    expect(installLocalTarPack.mock.calls[0]?.[0]).toBe("audio-n4-exams");
    expect(installLocalTarPack.mock.calls[0]?.[1]?.byteLength).toBe(
      payload.byteLength,
    );
    expect(meta.packId).toBe("audio-n4-exams");
    expect(await store.listInstalled()).toHaveLength(1);

    const installedHtml = renderToStaticMarkup(
      <ExtensionPackManagerCard
        store={store}
        initialPacks={[]}
        initialInstalled={installed}
      />,
    );
    expect(installedHtml).toContain("Đã nạp v1.0.0");
  });

  it("rejects oversized or empty local .tar files before reading arrayBuffer()", async () => {
    const installLocalTarPack = vi.fn();
    const store = makeStore({ installLocalTarPack });

    const oversizedArrayBuffer = vi.fn();
    await expect(
      importLocalExamAudioTar(
        {
          name: "too-big.tar",
          size: MAX_EXTENSION_BYTES + 1,
          arrayBuffer: oversizedArrayBuffer,
        },
        store,
      ),
    ).rejects.toThrow(/vượt quá giới hạn/i);
    expect(oversizedArrayBuffer).not.toHaveBeenCalled();
    expect(installLocalTarPack).not.toHaveBeenCalled();

    const emptyArrayBuffer = vi.fn();
    await expect(
      importLocalExamAudioTar(
        {
          name: "empty.tar",
          size: 0,
          arrayBuffer: emptyArrayBuffer,
        },
        store,
      ),
    ).rejects.toThrow(/rỗng/i);
    expect(emptyArrayBuffer).not.toHaveBeenCalled();
    expect(installLocalTarPack).not.toHaveBeenCalled();
  });

  it("renders Xóa gói button for file-only audio-n4-exams when omitted from catalog and removes it on click", async () => {
    let installed: InstalledExtensionMeta[] = [];
    const installLocalTarPack = vi.fn(
      async (packId: "audio-n4-exams", bytes: Uint8Array<ArrayBuffer>) => {
        const meta: InstalledExtensionMeta = {
          packId,
          version: "1.2.0",
          sha256: "c".repeat(64),
          sizeBytes: bytes.byteLength,
          installedAt: "2026-12-08T00:00:00Z",
          storageBackend: "dexie",
        };
        installed = [meta];
        return meta;
      },
    );
    const removePack = vi.fn(async (packId: string) => {
      installed = installed.filter((m) => m.packId !== packId);
    });
    const listInstalled = vi.fn(async () => installed);

    const store = makeStore({
      installLocalTarPack,
      removePack,
      listInstalled,
    });

    const payload = buildExamTar("n4-2024-07");
    await importLocalExamAudioTar(
      {
        name: "audio-n4-exams-1.2.0.tar",
        size: payload.byteLength,
        arrayBuffer: async () => payload.buffer.slice(0),
      },
      store,
    );

    const installedHtml = renderToStaticMarkup(
      <ExtensionPackManagerCard
        store={store}
        initialPacks={[VOCAB_AUDIO_PACK]}
        initialInstalled={installed}
      />,
    );
    expect(installedHtml).toContain("Đã nạp v1.2.0");
    expect(installedHtml).toContain(
      'data-ocid="account.extensions.remove.audio-n4-exams"',
    );
    expect(installedHtml).toContain("Xóa gói");

    const removeClick = capturedButtons.get(
      "account.extensions.remove.audio-n4-exams",
    );
    expect(removeClick).toBeDefined();
    removeClick?.();
    await vi.waitFor(() => {
      expect(removePack).toHaveBeenCalledWith("audio-n4-exams");
      expect(listInstalled).toHaveBeenCalled();
    });

    const afterRemoveHtml = renderToStaticMarkup(
      <ExtensionPackManagerCard
        store={store}
        initialPacks={[VOCAB_AUDIO_PACK]}
        initialInstalled={installed}
      />,
    );
    expect(afterRemoveHtml).not.toContain("Đã nạp v1.2.0");
    expect(afterRemoveHtml).not.toContain(
      'data-ocid="account.extensions.remove.audio-n4-exams"',
    );

    // When audio-n4-exams is already in the catalog, avoid duplicate remove buttons
    const catalogHtml = renderToStaticMarkup(
      <ExtensionPackManagerCard
        store={store}
        initialPacks={[EXAM_AUDIO_PACK_PRIVATE]}
        initialInstalled={[
          {
            packId: "audio-n4-exams",
            version: "1.2.0",
            sha256: "c".repeat(64),
            sizeBytes: 4,
            installedAt: "2026-12-08T00:00:00Z",
            storageBackend: "dexie",
          },
        ]}
      />,
    );
    expect(
      catalogHtml.match(
        /data-ocid="account\.extensions\.remove\.audio-n4-exams"/g,
      ),
    ).toHaveLength(1);
  });

  it("allows relative /packs/extensions/audio-n4-exams.tar on http://localhost:5173 and blocks it on HTTPS origins", () => {
    const relativeExamPack: ExtensionPackEntry = {
      ...EXAM_AUDIO_PACK_PRIVATE,
      access: "public",
      url: "/packs/extensions/audio-n4-exams.tar",
    };

    vi.stubGlobal("location", {
      href: "http://localhost:5173/tai-khoan",
      hostname: "localhost",
    });
    expect(canDownloadExtensionPack(relativeExamPack, false, true)).toBe(true);

    vi.stubGlobal("location", {
      href: "https://luyenjlpt.vn/tai-khoan",
      hostname: "luyenjlpt.vn",
    });
    expect(canDownloadExtensionPack(relativeExamPack, true, true)).toBe(false);
  });

  it("disables catalog Xóa gói while local .tar file.arrayBuffer() is pending", async () => {
    const examTarBytes = buildExamTar("n4-2024-07");
    let resolveBuffer!: (buf: ArrayBuffer) => void;
    const pendingBuffer = new Promise<ArrayBuffer>((resolve) => {
      resolveBuffer = resolve;
    });

    const installLocalTarPack = vi.fn(
      async (packId: "audio-n4-exams", bytes: Uint8Array<ArrayBuffer>) => ({
        packId,
        version: "1.2.0",
        sha256: "d".repeat(64),
        sizeBytes: bytes.byteLength,
        installedAt: "2026-12-08T00:00:00Z",
        storageBackend: "dexie" as const,
      }),
    );

    const installedMeta: InstalledExtensionMeta = {
      packId: "audio-n4-exams",
      version: "1.0.0",
      sha256: "a".repeat(64),
      sizeBytes: examTarBytes.byteLength,
      installedAt: "2026-12-08T00:00:00Z",
      storageBackend: "dexie",
    };

    const store = makeStore({
      installLocalTarPack,
      listInstalled: vi.fn(async () => [installedMeta]),
    });

    const props = {
      store,
      initialPacks: [EXAM_AUDIO_PACK_PRIVATE],
      initialInstalled: [installedMeta],
    };

    hookHarness.active = true;
    const render = () => {
      hookHarness.cursor = 0;
      return ExtensionPackManagerCard(props);
    };

    const initialTree = render();
    const removeBefore = findElementByOcid(
      initialTree,
      "account.extensions.remove.audio-n4-exams",
    );
    expect(removeBefore?.props.disabled).toBe(false);

    const fileInput = findElementByOcid(
      initialTree,
      "account.extensions.import_tar.audio-n4-exams",
    );
    const onChange = fileInput?.props.onChange as (event: {
      target: {
        files: Array<{
          name: string;
          size: number;
          arrayBuffer: () => Promise<ArrayBuffer>;
        }>;
        value: string;
      };
    }) => void;

    onChange({
      target: {
        files: [
          {
            name: "audio-n4-exams-1.2.0.tar",
            size: examTarBytes.byteLength,
            arrayBuffer: () => pendingBuffer,
          },
        ],
        value: "audio-n4-exams-1.2.0.tar",
      },
    });

    const pendingTree = render();
    const removeWhileImporting = findElementByOcid(
      pendingTree,
      "account.extensions.remove.audio-n4-exams",
    );
    expect(removeWhileImporting?.props.disabled).toBe(true);

    resolveBuffer(examTarBytes.buffer.slice(0));
    await vi.waitFor(() => {
      expect(installLocalTarPack).toHaveBeenCalledTimes(1);
    });
    await Promise.resolve();

    const settledTree = render();
    const removeAfter = findElementByOcid(
      settledTree,
      "account.extensions.remove.audio-n4-exams",
    );
    expect(removeAfter?.props.disabled).toBe(false);
  });

  it("surfaces removePack failure as Vietnamese error message and keeps Xóa gói button available for retry", async () => {
    const installedMeta: InstalledExtensionMeta = {
      packId: "audio-n4-exams",
      version: "1.2.0",
      sha256: "e".repeat(64),
      sizeBytes: 1024,
      installedAt: "2026-12-08T00:00:00Z",
      storageBackend: "dexie",
    };

    const removePack = vi
      .fn()
      .mockRejectedValueOnce(new Error("IndexedDB locked"));
    const listInstalled = vi.fn(async () => [installedMeta]);
    const store = makeStore({
      installLocalTarPack: vi.fn(),
      removePack,
      listInstalled,
    });

    const props = {
      store,
      initialPacks: [VOCAB_AUDIO_PACK],
      initialInstalled: [installedMeta],
    };

    hookHarness.active = true;
    const render = () => {
      hookHarness.cursor = 0;
      return ExtensionPackManagerCard(props);
    };

    const initialTree = render();
    const removeButton = findElementByOcid(
      initialTree,
      "account.extensions.remove.audio-n4-exams",
    );
    expect(removeButton?.props.disabled).toBe(false);
    (removeButton?.props.onClick as () => void)();

    await vi.waitFor(() => {
      expect(removePack).toHaveBeenCalledWith("audio-n4-exams");
      expect(listInstalled).toHaveBeenCalled();
    });
    await Promise.resolve();

    const errorTree = render();
    const statusEl = findElementByOcid(errorTree, "account.extensions.status");
    expect(collectText(statusEl)).toContain(
      "Không thể xóa gói audio-n4-exams: IndexedDB locked",
    );
    const retryButton = findElementByOcid(
      errorTree,
      "account.extensions.remove.audio-n4-exams",
    );
    expect(retryButton).not.toBeNull();
    expect(retryButton?.props.disabled).toBe(false);
  });

  it("keeps controls disabled across unmount/remount, refreshes the remounted card when prior-mount import finishes, and serializes concurrent removal", async () => {
    const examTarBytes = buildExamTar("n4-2024-07");
    let resolveBuffer!: (buf: ArrayBuffer) => void;
    const pendingBuffer = new Promise<ArrayBuffer>((resolve) => {
      resolveBuffer = resolve;
    });

    const events: string[] = [];
    let installed: InstalledExtensionMeta[] = [];

    const installLocalTarPack = vi.fn(
      async (packId: "audio-n4-exams", bytes: Uint8Array<ArrayBuffer>) => {
        events.push("install");
        const meta: InstalledExtensionMeta = {
          packId,
          version: "1.2.0",
          sha256: "f".repeat(64),
          sizeBytes: bytes.byteLength,
          installedAt: "2026-12-08T00:00:00Z",
          storageBackend: "dexie",
        };
        installed = [meta];
        return meta;
      },
    );
    const removePack = vi.fn(async (packId: string) => {
      events.push("remove");
      installed = installed.filter((m) => m.packId !== packId);
    });
    const listInstalled = vi.fn(async () => installed);

    const store = makeStore({
      installLocalTarPack,
      removePack,
      listInstalled,
    });

    const importPromise = importLocalExamAudioTar(
      {
        name: "audio-n4-exams-1.2.0.tar",
        size: examTarBytes.byteLength,
        arrayBuffer: () => pendingBuffer,
      },
      store,
    );

    expect(hasActivePackMutation()).toBe(true);

    // Mount the second (remounted) card while prior-mount import is still pending (initial installed is empty)
    hookHarness.reset();
    hookHarness.active = true;
    const remountProps = {
      store,
      initialPacks: [VOCAB_AUDIO_PACK],
      initialInstalled: [] as InstalledExtensionMeta[],
    };
    const renderRemounted = () => {
      hookHarness.cursor = 0;
      hookHarness.effects = [];
      return ExtensionPackManagerCard(remountProps);
    };

    const pendingTree = renderRemounted();
    hookHarness.runEffects();
    const inputWhilePending = findElementByOcid(
      pendingTree,
      "account.extensions.import_tar.audio-n4-exams",
    );
    expect(inputWhilePending?.props.disabled).toBe(true);
    expect(
      findElementByOcid(
        pendingTree,
        "account.extensions.remove.audio-n4-exams",
      ),
    ).toBeNull();

    // Resolve prior-mount import and verify THIS SAME remounted card refreshes automatically
    resolveBuffer(examTarBytes.buffer.slice(0));
    await importPromise;
    await vi.waitFor(() => {
      expect(listInstalled.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
    await Promise.resolve();

    const refreshedTree = renderRemounted();
    expect(
      collectText(
        findElementByOcid(
          refreshedTree,
          "account.extensions.local_tar.installed",
        ),
      ),
    ).toContain("Đã nạp v1.2.0");
    const removeAfterImport = findElementByOcid(
      refreshedTree,
      "account.extensions.remove.audio-n4-exams",
    );
    expect(removeAfterImport).not.toBeNull();
    expect(removeAfterImport?.props.disabled).toBe(false);
    expect(
      findElementByOcid(
        refreshedTree,
        "account.extensions.import_tar.audio-n4-exams",
      )?.props.disabled,
    ).toBe(false);

    // Verify concurrent removal enqueued during an in-flight import serializes strictly after import
    let resolveBuffer2!: (buf: ArrayBuffer) => void;
    const pendingBuffer2 = new Promise<ArrayBuffer>((resolve) => {
      resolveBuffer2 = resolve;
    });
    events.length = 0;
    const importPromise2 = importLocalExamAudioTar(
      {
        name: "audio-n4-exams-1.2.0.tar",
        size: examTarBytes.byteLength,
        arrayBuffer: () => pendingBuffer2,
      },
      store,
    );
    const removePromise = enqueuePackMutation("audio-n4-exams", "remove", () =>
      store.removePack("audio-n4-exams"),
    );
    resolveBuffer2(examTarBytes.buffer.slice(0));
    await Promise.all([importPromise2, removePromise]);

    expect(events).toEqual(["install", "remove"]);
    expect(await store.listInstalled()).toEqual([]);
    expect(hasActivePackMutation()).toBe(false);
  });

  it("ignores stale mount-time refreshLocalState() when it resolves after a newer post-import refresh", async () => {
    const examTarBytes = buildExamTar("n4-2024-07");
    let resolveBuffer!: (buf: ArrayBuffer) => void;
    const pendingBuffer = new Promise<ArrayBuffer>((resolve) => {
      resolveBuffer = resolve;
    });

    let resolveStaleQuota!: (quota: {
      usageBytes: number;
      quotaBytes: number;
      persisted: boolean;
    }) => void;
    const staleQuotaPromise = new Promise<{
      usageBytes: number;
      quotaBytes: number;
      persisted: boolean;
    }>((resolve) => {
      resolveStaleQuota = resolve;
    });

    let installed: InstalledExtensionMeta[] = [];
    const installLocalTarPack = vi.fn(
      async (packId: "audio-n4-exams", bytes: Uint8Array<ArrayBuffer>) => {
        const meta: InstalledExtensionMeta = {
          packId,
          version: "1.2.0",
          sha256: "f".repeat(64),
          sizeBytes: bytes.byteLength,
          installedAt: "2026-12-08T00:00:00Z",
          storageBackend: "dexie",
        };
        installed = [meta];
        return meta;
      },
    );

    let quotaCall = 0;
    const estimateQuota = vi.fn(() => {
      quotaCall += 1;
      if (quotaCall === 1) return staleQuotaPromise;
      return Promise.resolve({
        usageBytes: examTarBytes.byteLength,
        quotaBytes: 500_000_000,
        persisted: true,
      });
    });

    const listInstalled = vi.fn(async () => [...installed]);
    const store = makeStore({
      installLocalTarPack,
      listInstalled,
      estimateQuota,
    });

    const importPromise = importLocalExamAudioTar(
      {
        name: "audio-n4-exams-1.2.0.tar",
        size: examTarBytes.byteLength,
        arrayBuffer: () => pendingBuffer,
      },
      store,
    );

    hookHarness.reset();
    hookHarness.active = true;
    const props = {
      store,
      initialPacks: [VOCAB_AUDIO_PACK],
      initialInstalled: [] as InstalledExtensionMeta[],
    };
    const render = () => {
      hookHarness.cursor = 0;
      hookHarness.effects = [];
      return ExtensionPackManagerCard(props);
    };

    render();
    hookHarness.runEffects();
    expect(estimateQuota).toHaveBeenCalledTimes(1);

    // Complete import -> triggers newer refreshLocalState() (reqId = 2) whose quota resolves immediately
    resolveBuffer(examTarBytes.buffer.slice(0));
    await importPromise;
    await vi.waitFor(() => {
      expect(estimateQuota).toHaveBeenCalledTimes(2);
    });
    await Promise.resolve();

    const freshTree = render();
    expect(
      collectText(
        findElementByOcid(freshTree, "account.extensions.local_tar.installed"),
      ),
    ).toContain("Đã nạp v1.2.0");
    expect(
      findElementByOcid(freshTree, "account.extensions.remove.audio-n4-exams"),
    ).not.toBeNull();

    // Now resolve the stale mount-time estimateQuota() (reqId = 1, whose listInstalled() returned [])
    resolveStaleQuota({
      usageBytes: 0,
      quotaBytes: 500_000_000,
      persisted: true,
    });
    await Promise.resolve();
    await Promise.resolve();

    const afterStaleTree = render();
    expect(
      collectText(
        findElementByOcid(
          afterStaleTree,
          "account.extensions.local_tar.installed",
        ),
      ),
    ).toContain("Đã nạp v1.2.0");
    expect(
      findElementByOcid(
        afterStaleTree,
        "account.extensions.remove.audio-n4-exams",
      ),
    ).not.toBeNull();
  });
});
