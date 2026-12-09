# Kế hoạch Coding chi tiết Bộ dữ liệu & Tài nguyên học liệu đã chốt (Pha 2: `writing-plans`)

- **Goal:** Triển khai đầy đủ 20 Task (`Task 1`..`Task 20`, ánh xạ 1-1 với `TK-01`..`TK-20`) nhằm tách cứng 2 cấu hình đóng gói `public-open` vs `personal-study`, vá toàn bộ 6 lỗ hổng thực chứng trong mã nguồn, xây dựng pipeline dữ liệu mở sạch (Audio 2 tầng, Pitch Accent OJAD `〜ます`, Từ điển 2 lớp `dict-javi-core`, Tokenizer `BSD-3-Clause`, KanjiVG `r20260714` + `RADKFILE` Phần 1), đồng bộ ghi công + Tauri allowlist, và khóa cổng QA thực chứng trên gói thật.
- **Architecture:** Monorepo pnpm (`frontend/` React + TypeScript + Vite + TanStack Router; `infra/scripts/` TypeScript build & verification pipelines chạy qua `tsx`; `desktop/` và `mobile/` Tauri v2). Dữ liệu học liệu mở được đóng gói tách rời khỏi mã nguồn `AGPL-3.0-only` dưới dạng gói mở rộng (`extensions-index.json` + `.json.gz`/`.tar`, trần `104_857_600` bytes). Mọi kiểm chứng biên giới `public-open` chạy theo cơ chế fail-closed (allowlist) tại cả tầng workspace (`git ls-files`) lẫn tầng sản phẩm build (`frontend/public/packs/`, `infra/packs/`, `frontend/dist/packs/`).
- **Tech Stack:** TypeScript 7.0.2 (`infra/scripts/package.json:24`, `frontend/package.json:30`), Node.js, pnpm workspace, Vitest, Playwright E2E, Node built-in test runner (`node --test`), Vite, React 19, Tauri v2, ffmpeg/ffprobe, Web Worker / WASM (`lindera-wasm` cho mốc v0.5+ tách riêng), `graphify`.
- **Spec:**
  - Quyết định chốt gốc: [2026-12-08-quyet-dinh-chot-bo-du-lieu-va-tai-nguyen.md](./2026-12-08-quyet-dinh-chot-bo-du-lieu-va-tai-nguyen.md)
  - Kế hoạch thực hiện Pha 1 (Tickets & Waves): [2026-12-08-ke-hoach-thuc-hien-bo-du-lieu-chot.md](./2026-12-08-ke-hoach-thuc-hien-bo-du-lieu-chot.md)
- **Global Constraints:**
  1. **0% AI cloud (`AD-18`):** Cấm gửi văn bản, giọng nói hay yêu cầu tra cứu ra dịch vụ đám mây. `Web Speech` khóa cứng `localService === true`; `VOICEVOX Nemo` chỉ chạy trên endpoint loopback (`127.0.0.1` / `localhost`, chặn redirect ra ngoài loopback) ở máy build cục bộ, không nhúng engine/model vào Tauri.
  2. **Giữ nguyên 21 route tiếng Việt trong `App.tsx`:** Bảo toàn toàn bộ 21 route (`18` route trong smoke suite `tests/web/routes.spec.ts` + 3 route `/tu-doc`, `/tra-nhanh`, `/so-tay`), đồng thời bổ sung kiểm tra đích cho `/tu-doc` và `/tra-nhanh`.
  3. **Tách rạch ròi 2 profile & bảo toàn ID N4:** `public-open` chỉ đóng gói bộ fixture tự soạn sạch bản quyền (`open-n4-*`, `open-n3-*` không trùng khóa tiến độ Supabase `(user_id, level, item_id)` của dữ liệu cá nhân) + 10 gói mở rộng được duyệt; `personal-study` giữ trọn 100% ID N4 Minna (`1.182` từ vựng, `118` kanji, `388` từ ghép, `148` ngữ pháp, `403` compound nguồn), 9 đề N4 và 4 sách N3.
  4. **Hành vi trang cố định & trần APK:** `/ngu-phap/$patternId` không có quiz (chỉ hiển thị Cách chia, Ý nghĩa, Cách dùng, Ví dụ); `/tien-do` giữ nguyên thông báo `"Bạn chưa có tiến độ nào"` khi người dùng chưa có tiến độ (không hiện số 0%); giữ gói mở rộng tùy chọn ngoài APK Android để không vượt trần `60 MiB` (`native.yml:228`).
  5. **Ranh giới bản quyền:** Gói mở rộng tách khỏi `AGPL-3.0-only`; cấm `IPADIC`, `KanjiDictVN`, cầu nối `en → ja ∩ vi`, đảo chiều `vi → ja`, nguồn `NC`/`ND`, `RADKFILE2`/`KRADFILE2` (Jim Rose) và audio `jlpt.jp`.
  6. **Chuẩn lệnh Windows PowerShell 5.1:** Không nối chuỗi native command bằng `;` mà không kiểm `$LASTEXITCODE`; chạy từng lệnh độc lập hoặc dùng script pnpm chuẩn và khôi phục biến môi trường trong `finally`.
- **Review Focus (Các điểm rủi ro nghiêm trọng cần reviewer soi kỹ):**
  1. **Chống rò rỉ tàn dư giữa 2 profile (`Task 1`, `Task 2`, `Task 19`):** Chạy `packs:build:personal` xong chuyển lại `packs:build` (`public-open`) phải dọn sạch mọi thư mục `n3/<realVersion>` và tệp `.tar` cá nhân; cổng `verify-public-open.ts` phải quét fail-closed cả `frontend/public/packs/`, `frontend/dist/packs/` lẫn `CREDITS-AUDIO.json` bên trong `.tar`.
  2. **Chống lỗi tar ustar & lệch `packId`/`entryKey` (`Task 4`, `Task 5`, `Task 19`):** Checksum tar 8-byte octal phải tính *sau* khi ghi `prefix` tại offset `345`; `Flashcard.tsx` không còn hardcode `audio-n4-vocab`, dùng đúng `<word.id>.opus`.
  3. **Chống lỗi ngữ âm `heiban [0]` và `〜ます` (`Task 6`, `Task 7`):** Giữ `[0]` trong dữ liệu học `pitch-*.json`, chỉ đổi `AccentPhrase.accent = moraCount` + gọi `/mora_pitch` khi gửi Nemo; `deriveMasuPitch` bắt buộc đếm mora bằng `splitMorae` (không dùng `reading.length`); `VocabularyPage.tsx` xóa sạch tra cứu theo riêng mặt chữ `byWord`.
  4. **Chống sai nghĩa & XSS ở từ điển 2 lớp (`Task 8`, `Task 9`, `Task 10`, `Task 11`):** Chặn cầu nối `en → ja ∩ vi` và đảo chiều `vi → ja`; `minnaOverlapCount === 0` phải trả `null` + `"unmeasured"`; URL Wiktionary chỉ cho phép tiền tố `https://vi.wiktionary.org/`; cấm ghép máy móc Hán Việt cho *kunyomi*/*ateji* (`今日`, `大人`, `食べる`).
  5. **Chống lỗi cột `pron` & tách giấy phép `BSD-3-Clause` (`Task 12`, `Task 13`, `Task 14`):** Khóa cột `kana` (`f[17]`, cột 21), cấm `pron` (`f[9]`, cột 13); không so sánh `cost` chéo giữa UniDic và NAIST-jdic; không chứa `jlpt` (Tanos `CC-BY`) hay chữ `IPADIC` trong payload `BSD-3-Clause`; SEC-E12-01 trong `tokenizer.worker.ts` luôn xanh.
  6. **Chống lệch hệ quy chiếu nét viết & lẫn phần 2 RADKFILE (`Task 15`, `Task 16`, `Task 17`):** Cấm đọc `<jlpt>` trong KANJIDIC2; xử lý biên chữ 1 nét ngang/dọc (`一`, `丨`) không sinh `NaN`; chặn `RADKFILE2`/`KRADFILE2` (Jim Rose) và ký tự lỗi giải mã EUC-JP (`\uFFFD`).
  7. **Khớp 1-1 Tauri allowlist (`Task 18`):** Mọi URL trên `AboutPage.tsx` phải trùng khớp chính xác giữa `desktop/src-tauri/capabilities/default.json` và `mobile/src-tauri/capabilities/default.json`, không thêm wildcard lỏng lẻo.

---

## 1. Canonical Cross-Workstream Interfaces (Chốt thống nhất & Hòa giải xung đột)

Các xung đột/trùng lặp giữa 6 bản kế hoạch phân hệ đã được hòa giải dứt điểm như sau:
1. **Hợp nhất cổng kiểm toán `public-open` (`TK-02` vs `TK-19`):** Dùng duy nhất `infra/scripts/src/verify-public-open.ts` (`pnpm packs:gate:public-open`, tạo ở `Task 2`, mở rộng kiểm `.tar`/`CREDITS-AUDIO.json` ở `Task 19`). Không tạo bản trùng `audit-public-open.ts`.
2. **Hợp nhất công cụ duyệt mù Nemo (`TK-06` vs `TK-19`):** Dùng duy nhất `infra/scripts/src/nemo-spotcheck.ts` (tạo ở `Task 6` với đủ 5 nhóm khó `HardCaseCategory`, tái sử dụng trong `qa-real-packs.ts` ở `Task 19`). Không tạo bản trùng `nemo-blind-review.ts`.
3. **Thống nhất schema `CREDITS-AUDIO.json` (`TK-04` vs `TK-18`):** Chốt một cặp interface duy nhất `AudioClipCredit` + `CreditsAudioFile` + `validateCreditsAudio` trong `infra/scripts/src/build-audio-packs.ts`.
4. **Thống nhất hàm chuẩn hóa khóa từ vựng (`TK-05` vs `TK-07`):** Đặt hàm thuần `normalizePitchLookupKey(word, reading)` trong `frontend/src/core/audio/pitch.ts` ngay ở `Task 4` để `vocab-audio-tier1.ts`, `build-pitch-pack.ts` và `VocabularyPage.tsx` dùng chung một nguồn chân lý.
5. **Chuyển tiếp `jlpt` trong `UnifiedSearchHit` (`TK-10` vs `TK-13`):** `Task 10` thêm `jlpt?: DictEntry["jlpt"]` vào `UnifiedSearchHit` và chuyển tiếp `e.jlpt` ngay khi sửa `search.ts`, giúp `Task 13` không phải sửa đè `search.ts`.
6. **Quyền sở hữu `NOTICE_KANJIVG_TEXT` (`TK-15` vs `TK-18`):** `Task 15` cập nhật `NOTICE_KANJIVG_TEXT` trong `kanjivg-pack.ts` ghi đủ `r20260714` và `JSON stroke paths & radical trees`; `Task 18` chỉ đối chiếu bằng contract test.

### 1.1. Profile & Extension Allowlist (`infra/scripts/src/packs.ts`, `infra/scripts/src/extensions.ts`, `frontend/src/core/extensions/types.ts`)

```ts
// infra/scripts/src/packs.ts
export type PackProfile = "public-open" | "personal-study";

// infra/scripts/src/extensions.ts
export const PUBLIC_OPEN_EXTENSION_IDS = new Set([
  "kanjivg-n4",
  "kanjivg-n3",
  "kanjivg-joyo",
  "radicals-edrdg",
  "dict-javi-core",
  "tokenizer-wasm",
  "pitch-n4",
  "pitch-n3",
  "audio-n4-vocab",
  "audio-n3-vocab",
] as const); // Gỡ audio-n3-choukai khỏi release hiện tại (hoãn biên soạn/thu âm sang milestone nội dung riêng)

export const PUBLIC_OPEN_LICENSES = new Set([
  "CC-BY-4.0",
  "CC-BY-SA-3.0",
  "CC-BY-SA-4.0",
  "BSD-3-Clause",
  "MIT",
  "Unicode-3.0",
] as const);
```

### 1.2. Audio Pack Manifest & `CREDITS-AUDIO.json` (`infra/scripts/src/build-audio-packs.ts`)

```ts
export interface AudioClipCredit {
  entryKey: string; // vd: "v001.opus" (thuần ASCII, <= 200 ký tự qua isSafeEntryPath)
  sha256: string; // bắt buộc khớp 1-1 với byte clip .opus trong TAR
  source: "kanji-alive" | "tufs" | "voicevox-nemo" | "personal-exam-source";
  license: "CC-BY-4.0" | "VOICEVOX-Nemo-Terms" | "Personal-Study-Only";
  licenseUrl: string;
  sourceUrl?: string;
  attribution: string;
  modifiedNote: string; // vd: "Transcoded to Opus 28 kbps mono voip"
  termsUrl?: string; // bắt buộc khi source === "voicevox-nemo"
  restrictions?: string[]; // bắt buộc chứa "機械学習での利用" khi source === "voicevox-nemo"
}

export interface CreditsAudioFile {
  schemaVersion: 1;
  packId: string;
  version: string;
  profile: PackProfile;
  generatedAt: string;
  entries: AudioClipCredit[];
}

export function validateCreditsAudio(raw: unknown): string[];
```

### 1.3. Pitch Accent & Khóa chuẩn hóa dùng chung (`frontend/src/core/audio/pitch.ts`)

```ts
export function normalizePitchLookupKey(word: string, reading: string): string;

export interface PitchEntry {
  downsteps: number[];
  source: "kanjium" | "unidic" | "wiktionary-tokyo" | "ojad-masu";
  matchType: "exact" | "dictionary-form";
  dictWord?: string;
  dictReading?: string;
}
```

### 1.4. Từ điển 2 lớp `DictPack` v2 (`frontend/src/core/dictionary/types.ts`)

```ts
export type DictSenseViSource = "tufs-vi" | "wiktionary-vi" | "curriculum-vi" | "jmdict-vi";
export type DictSenseEnSource = "jmdict-en";
export type DictSenseSource = DictSenseViSource | DictSenseEnSource;
export type DictLicense = "CC-BY-4.0" | "CC-BY-SA-4.0";

export interface DictSenseAttribution {
  url: string; // bắt buộc prefix "https://vi.wiktionary.org/" cho wiktionary-vi
  revision: string;
  modified: boolean;
  shareAlike: boolean;
}

export interface DictSense {
  text: string;
  source: DictSenseSource;
  license: DictLicense;
  reviewed: boolean;
  attribution?: DictSenseAttribution;
}

export interface DictExample {
  ja: string;
  vi: string;
  source: "talpco" | "tufs" | "curriculum";
  license: DictLicense;
  sentenceId?: string;
}
```

### 1.5. Tokenizer `BSD-3-Clause` v2 & Nhãn Reader (`infra/scripts/src/tokenizer-pack.ts`, `frontend/src/core/reader/localReader.ts`)

```ts
export const TOKENIZER_PAYLOAD_FORMAT_V2 = "bsd3-unidic-compact-v2" as const;

export interface TokenizerDictEntry {
  surface: string;
  readingKatakana: string; // trích từ cột kana f[17], CẤM pron f[9]
  baseForm: string;
  pos: string;
  pitch?: number[]; // trích từ cột aType f[23]
  // CẤM trường jlpt (Tanos CC-BY) trong payload BSD-3-Clause v2
}

export type JlptBand = "n5" | "n4" | "n3-plus" | "curriculum" | "none";
export type TokenLevelBadge =
  | { kind: "curriculum"; label: string; lesson?: number }
  | { kind: "tanos-estimate"; level: "n5" | "n4" | "n3" | "n2" | "n1"; label: string };
```

### 1.6. KanjiVG Bounding Box chuẩn hóa (`frontend/src/core/kanji/kanjivgTypes.ts`)

```ts
export type StrokeCoordSpace = "viewbox-109" | "bbox-100";

export interface KanjiVgPack {
  version: string;
  license: "CC-BY-SA-3.0";
  attribution: string;
  coordSpace?: StrokeCoordSpace;
  entries: Record<string, KanjiVgEntry>;
  strokeIndex: StrokeIndexEntry[];
}
```

### 1.7. Tauri `opener:allow-open-url` & `.graphifyignore`

- Danh sách 18 exact URL chuẩn (sau phần tử OAuth Supabase) đồng bộ 1-1 giữa `frontend/src/pages/AboutPage.tsx`, `desktop/src-tauri/capabilities/default.json` và `mobile/src-tauri/capabilities/default.json` được chốt nguyên văn tại `Task 18`.
- Tệp `.graphifyignore` ở gốc repo (không dùng `.graphifyinclude`) được chốt nguyên văn tại `Task 20`.

---

## 2. Bảng Ánh xạ 1-1 (`TK-01`..`TK-20` ↔ `Task 1`..`Task 20`)

| Ticket | Task | Phân hệ | Tệp chính bị tạo / sửa |
| :---: | :---: | :---: | --- |
| `TK-01` | `Task 1` | 1 | `infra/scripts/src/packs.ts`, `infra/scripts/src/extensions.ts`, `package.json` |
| `TK-02` | `Task 2` | 1 | `infra/scripts/src/verify-public-open.ts`, `.github/workflows/ci.yml`, `web-deploy.yml` |
| `TK-03` | `Task 3` | 1 | `infra/scripts/src/import-n3.ts`, `verify-n3.ts`, `core/content/{types,validate}.ts`, `doc_hieu.jsonl` |
| `TK-04` | `Task 4` | 2 | `build-audio-packs.ts`, `core/audio/pitch.ts`, `core/extensions/types.ts`, `Flashcard.tsx`, `VocabularyPage.tsx` |
| `TK-05` | `Task 5` | 2 | `infra/scripts/src/vocab-audio-tier1.ts`, `build-audio-packs.ts`, `webAudioAdapter.ts` |
| `TK-06` | `Task 6` | 2 | `infra/scripts/src/voicevox-nemo.ts`, `infra/scripts/src/nemo-spotcheck.ts` |
| `TK-07` | `Task 7` | 2 | `build-pitch-pack.ts`, `PitchBadge.tsx`, `Flashcard.tsx`, `VocabularyPage.tsx`, `choukai-n3-schema.ts` |
| `TK-08` | `Task 8` | 3 | `frontend/src/core/dictionary/types.ts`, `frontend/src/core/dictionary/validate.ts` |
| `TK-09` | `Task 9` | 3 | `infra/scripts/src/dict-pack.ts`, `infra/scripts/src/dict-pack.test.ts` |
| `TK-10` | `Task 10` | 3 | `core/dictionary/search.ts`, `GlobalSearchDialog.tsx`, `WordLookupHost.tsx` |
| `TK-11` | `Task 11` | 3 | `infra/scripts/src/hanviet-candidates.ts`, `dict-pack.ts`, `WordLookupHost.tsx` |
| `TK-12` | `Task 12` | 4 | `infra/scripts/src/tokenizer-unidic.ts`, `infra/scripts/src/tokenizer-pack.ts` |
| `TK-13` | `Task 13` | 4 | `tokenizer.worker.ts`, `core/reader/localReader.ts`, `pages/LocalReaderPage.tsx` |
| `TK-14` | `Task 14` | 4 | `tokenizer-lindera.ts`, `core/reader/compoundMerge.ts`, `tokenizer.worker.ts`, `tokenizerClient.ts` |
| `TK-15` | `Task 15` | 5 | `infra/scripts/src/kanjivg-pack.ts`, `core/extensions/types.ts`, `kanjivgSource.ts` |
| `TK-16` | `Task 16` | 5 | `kanjivgTypes.ts`, `strokeMatcher.ts`, `kanjivg-pack.ts`, `kanjivgSource.ts` |
| `TK-17` | `Task 17` | 5 | `radicals-pack.ts`, `radicalsTypes.ts`, `radicalsValidate.ts`, `radicalsSource.ts`, `RadicalLookupPanel.tsx`, `KanjiLibraryPage.tsx` |
| `TK-18` | `Task 18` | 6 | `NOTICE`, `AboutPage.tsx`, `desktop/.../default.json`, `mobile/.../default.json`, contract tests |
| `TK-19` | `Task 19` | 6 | `infra/scripts/src/qa-real-packs.ts`, `verify-public-open.ts`, `tests/web/audio-choukai.spec.ts` |
| `TK-20` | `Task 20` | 6 | `.graphifyignore`, `tests/repo/graphify-ignore.test.mjs` |

---

## 3. Chi tiết từng Task (`Task 1` .. `Task 20`)

### Phân hệ 1: Profile `public-open` / `personal-study`, Cổng CI & Hiệu đính N3 nội bộ

#### Task 1: Tách profile `public-open` vs `personal-study` trong `packs.ts`
- **Ánh xạ Ticket:** `TK-01` | **Blocked by:** Không
- **Files:**
  - Modify: `infra/scripts/src/packs.ts:34-132`, `infra/scripts/src/packs.ts:134-299`, `infra/scripts/src/packs.ts:301-318`
  - Modify: `infra/scripts/src/extensions.ts:9-44`
  - Modify: `frontend/src/adapters/content-pack/packSource.ts:70-104` (lưu `profile` trong cache metadata để không trộn cache giữa 2 profile)
  - Create: `infra/content/n4-open-sample/` và `infra/content/n3-open-sample/` (fixture tự soạn sạch bản quyền với tiền tố ID `open-n4-*` / `open-n3-*`)
  - Modify: `package.json:11-22`, `infra/scripts/package.json:6-19`
  - Modify: `tests/web/level-switcher.spec.ts:15-25`, `tests/mobile/ios/vocabulary.yaml:10-18` (tách assertion fixture công khai vs suite cá nhân `1.182` từ)
  - Test: `infra/scripts/src/packs.test.ts:15-174`, `infra/scripts/src/exams.test.ts:247-262`, `frontend/src/adapters/content-pack/packSource.test.ts`
- **Interfaces:**
  ```ts
  // infra/scripts/src/packs.ts
  export type PackProfile = "public-open" | "personal-study";
  export interface BuildPacksOptions { profile?: PackProfile; experimental?: boolean; }
  export interface VerifyPacksOptions { profile?: PackProfile; previousN4?: string; experimental?: boolean; }
  export function resolvePackProfile(rawProfile?: string, env?: NodeJS.ProcessEnv): PackProfile;
  export function buildPacks(root: string, experimentalOrOptions?: boolean | BuildPacksOptions): void;
  export function verifyPacks(root: string, previousOrOptions?: string | VerifyPacksOptions): void;

  // infra/scripts/src/extensions.ts
  export const PUBLIC_OPEN_EXTENSION_IDS: ReadonlySet<string>;
  export const PUBLIC_OPEN_LICENSES: ReadonlySet<string>;
  export function verifyExtensionsIndex(root: string, options?: { profile?: PackProfile }): string[];
  ```
- **Các bước TDD:**
  - [ ] **Red:** Cập nhật `infra/scripts/src/packs.test.ts` và `packSource.test.ts`: thêm test (1) build `public-open` chạy thành công từ checkout sạch (không có `infra/content/n4/`, `infra/dataset_n4_minnanihongo/`, `infra/dataset_n4_exams/`, `infra/content/n3/`), chỉ đóng gói fixture tự soạn `open-n4-*` / `open-n3-*` và dọn sạch tàn dư bản cá nhân; (2) thẻ fixture `open-n4-*` không trùng khóa tiến độ Supabase `(user_id, level, item_id)` của thẻ N4 cá nhân; (3) `packSource.ts` chuyển từ `personal-study` (`n3 1.0.1`) về `public-open` (`n3-open-sample 1.0.0`) không hiển thị cache cá nhân cũ và vẫn giữ nguyên progress/SRS tài khoản; (4) `resolvePackProfile("personal-study", { CI: "true" })` ném lỗi; (5) `verifyPacks` ở `public-open` từ chối `audio-n4-exams` / `access: "private-signed"` / ID ngoài 10 gói allowlist; chuyển test collision + `verifyN4AgainstDataset` sang `{ profile: "personal-study" }`.
  - [ ] **Chạy test xác nhận FAIL:** `pnpm --filter @luyen/infra-scripts test -- src/packs.test.ts`.
  - [ ] **Green:** Triển khai `resolvePackProfile`, fixture tự soạn `n4-open-sample`/`n3-open-sample`, chuẩn hóa `buildPacks`/`verifyPacks` (tách rõ đường `public-open` vs `personal-study`), cách ly cache theo `profile` trong `packSource.ts`, khai báo 10 ID `PUBLIC_OPEN_EXTENSION_IDS` + `PUBLIC_OPEN_LICENSES` trong `extensions.ts`, cập nhật smoke test công khai (`level-switcher.spec.ts`, `tests/mobile/ios/vocabulary.yaml`) và thêm script `packs:build:personal` / `packs:verify:personal`.
  - [ ] **Chạy test xác nhận PASS & verify (từng lệnh riêng trên PowerShell 5.1):**
    ```powershell
    pnpm --filter @luyen/infra-scripts test
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm packs:build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm packs:verify
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm typecheck
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm check
    ```

#### Task 2: Cổng CI fail-fast trên `ci.yml`, `web-deploy.yml` & `native.yml` (toàn bộ `frontend/dist/` + nội dung TAR)
- **Ánh xạ Ticket:** `TK-02` | **Blocked by:** `TK-01`
- **Files:**
  - Create: `infra/scripts/src/verify-public-open.ts`
  - Test: `infra/scripts/src/verify-public-open.test.ts`
  - Modify: `.gitignore` (thêm `infra/dataset_n3/`, `infra/content/n3/`, `infra/extensions-dist/personal/`)
  - Modify: `package.json:11-22`, `infra/scripts/package.json:6-19`
  - Modify: `.github/workflows/ci.yml:25-56`, `.github/workflows/web-deploy.yml:52-60`, `.github/workflows/native.yml:80-95,185-200,340-370`
- **Interfaces:**
  ```ts
  // infra/scripts/src/verify-public-open.ts
  export interface PublicOpenGateOptions {
    root: string;
    stagingDirs?: string[]; // mặc định ["frontend/public", "infra/packs", "frontend/dist"]
    allowExperimentalSample?: boolean;
    strictWorkspace?: boolean; // mặc định true trên đường công khai
    trackedFiles?: string[];
  }
  export interface PublicOpenGateResult { ok: boolean; violations: string[]; }
  export function auditPublicOpenWorkspace(trackedFiles: readonly string[], options?: { strictWorkspace?: boolean }): string[];
  export function auditPublicOpenTar(tarBytes: Uint8Array<ArrayBuffer>, expectedPackId: string): string[];
  export function auditPublicOpenStagingDir(root: string, stagingDir: string, options?: { allowExperimentalSample?: boolean }): string[];
  export function verifyPublicOpenGate(options: PublicOpenGateOptions): PublicOpenGateResult;
  ```
- **Các bước TDD:**
  - [ ] **Red:** Tạo `infra/scripts/src/verify-public-open.test.ts` kiểm chứng: (1) build `public-open` sạch trả `ok: true`; (2) còn sót `n3/1.0.0/vocabulary.json` thật hoặc tệp lạ đặt ngoài `/packs` trong `frontend/public/` hoặc `frontend/dist/` trả `ok: false`; (3) mọi `.tar` trong `public-open` bị từ chối nếu thiếu `CREDITS-AUDIO.json`, có clip `.opus` dư ngoài credits, lệch `sha256` clip, trùng tên entry sau chuẩn hóa, sai checksum header ustar, hoặc chứa `source: "voicevox-nemo"` / `"personal-exam-source"`; (4) `auditPublicOpenWorkspace` (mặc định strict) chặn `infra/de_jlptn4/`, `infra/dataset_n3/`, `infra/content/n3/`, `*.pdf`, và cảnh báo/chặn các tệp N4 Minna / 9 đề N4 đang còn trong `git ls-files` trước lần phát hành công khai đầu tiên.
  - [ ] **Chạy test xác nhận FAIL:** `pnpm --filter @luyen/infra-scripts test -- src/verify-public-open.test.ts`.
  - [ ] **Green:** Cập nhật `.gitignore`; cài đặt `infra/scripts/src/verify-public-open.ts` (allowlist fail-closed trên toàn bộ `frontend/dist/` + kiểm TAR ngay từ Wave 2), thêm `packs:gate:public-open`; gắn vào `ci.yml`, `web-deploy.yml` (trước `wrangler deploy`) và `native.yml` (sau bước build frontend Windows/Android/iOS và trước `gh release create`, giữ gói mở rộng tùy chọn ngoài APK dưới trần `60 MiB`).
  - [ ] **Chạy test xác nhận PASS & verify:**
    ```powershell
    pnpm --filter @luyen/infra-scripts test -- src/verify-public-open.test.ts
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm packs:build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm packs:verify
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm packs:gate:public-open
    ```

#### Task 3: Hiệu đính dữ liệu N3 nội bộ (`word_type`, giữ `p.90`, sửa `mock-07` Q1)
- **Ánh xạ Ticket:** `TK-03` | **Blocked by:** Không
- **Files:**
  - Modify: `frontend/src/core/content/types.ts:28-39`, `frontend/src/core/content/validate.ts:68-74`
  - Modify: `infra/scripts/src/import-n3.ts:174-223`, `infra/scripts/src/verify-n3.ts:102-160`
  - Modify: `infra/dataset_n3/jsonl/doc_hieu.jsonl:37`
  - Regenerate: `infra/content/n3/*.json` và nâng `infra/content/n3/VERSION` (`1.0.0` → `1.0.1`)
  - Test: `infra/scripts/src/verify-n3.test.ts:168-297`
- **Interfaces:**
  ```ts
  // infra/scripts/src/import-n3.ts
  export const CANONICAL_N3_WORD_TYPE_TAGS = [
    "danh từ", "động từ する", "tự động từ", "tha động từ", "động từ",
    "tính từ い", "tính từ な", "phó từ", "liên từ", "liên thể từ",
  ] as const;
  export type CanonicalN3WordTypeTag = (typeof CANONICAL_N3_WORD_TYPE_TAGS)[number];
  export interface NormalizedWordType {
    wordType: string;
    wordTypeRaw: string;
    wordTypeTags: CanonicalN3WordTypeTag[];
  }
  export function normalizeN3WordType(raw: string): NormalizedWordType;
  ```
- **Các bước TDD:**
  - [ ] **Red:** Trong `infra/scripts/src/verify-n3.test.ts`, thêm test kiểm đủ 31 biến thể `word_type` thực tế (tách `/`, ánh xạ `danh từ (katakana)` → `danh từ`, `tính từ đuôi い/な` → `tính từ い/な`, khử trùng lặp và sắp thứ tự chuẩn, giữ `wordTypeRaw`, ném lỗi với `"từ cảm thán"`); thêm test dataset thật xác nhận `mock-07` Q1 là `"①「それ」は何を指すか。"` (`answerIndex === 3`), `kanji.json` có 330 mục với `n3-kanji-k274` → `n3-kanji-k281` (không có `k275..k280`).
  - [ ] **Chạy test xác nhận FAIL:** `pnpm --filter @luyen/infra-scripts test -- src/verify-n3.test.ts`.
  - [ ] **Green:** Thêm `wordTypeRaw?: string`, `wordTypeTags?: string[]` vào `VocabWord` và `rowChecks.vocabulary`; cài đặt `normalizeN3WordType` trong `import-n3.ts` và kiểm tra trong `verify-n3.ts`; sửa dòng 37 `doc_hieu.jsonl`; chạy `pnpm --filter @luyen/infra-scripts content:n3` và nâng `infra/content/n3/VERSION` lên `1.0.1`.
  - [ ] **Chạy test xác nhận PASS & verify trong Wave 1 (độc lập trên fixture/thư mục tạm, không ghi `infra/packs/` và không gọi script của `Task 2`):**
    ```powershell
    pnpm --filter @luyen/infra-scripts test -- src/verify-n3.test.ts
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm typecheck
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm check
    ```
  - [ ] **Bước tích hợp sau khi `Task 2` hoàn tất (khôi phục trạng thái `public-open` trong `finally`):**
    ```powershell
    try {
      pnpm packs:build:personal
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
      pnpm packs:verify:personal
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally {
      pnpm packs:build
      pnpm packs:gate:public-open
    }
    ```

---

### Phân hệ 2: Audio Từ vựng 2 tầng, Pitch Accent OJAD `〜ます` & Schema Choukai N3

#### Task 4: Vá `build-audio-packs.ts`, `CREDITS-AUDIO.json`, `normalizePitchLookupKey` & đồng bộ `Flashcard.tsx`
- **Ánh xạ Ticket:** `TK-04` | **Blocked by:** `TK-01`
- **Files:**
  - Modify: `frontend/src/core/extensions/types.ts:3-10` (thêm `"audio-n3-vocab"`, `"pitch-n4"`, `"pitch-n3"`)
  - Modify: `frontend/src/core/audio/pitch.ts:1-69` (thêm `normalizePitchLookupKey`)
  - Modify: `infra/scripts/src/build-audio-packs.ts:14-20,51-85,92-159`
  - Modify: `frontend/src/adapters/extensions/extensionTransport.ts:190-241` (kiểm checksum header ustar & từ chối trùng tên entry sau chuẩn hóa)
  - Modify: `frontend/src/components/exam/ChoukaiPlayer.tsx:140-155`, `frontend/src/adapters/audio/webAudioAdapter.ts:335-355` (chặn gọi signed URL cho `audio-n4-exams` trên bản công khai khi thiếu blob cục bộ)
  - Modify: `frontend/src/components/vocabulary/Flashcard.tsx:34-50,221-227`
  - Modify: `frontend/src/pages/VocabularyPage.tsx:708-719`
  - Test: `infra/scripts/src/build-audio-packs.test.ts:1-50`, `frontend/src/adapters/extensions/extensionTransport.test.ts`, `frontend/src/core/audio/pitch.test.ts:1-43`, `frontend/src/components/vocabulary/Flashcard.test.tsx` (tạo mới nếu chưa có)
- **Interfaces:**
  ```ts
  // infra/scripts/src/build-audio-packs.ts
  export function splitUstarPath(entryName: string): { prefix: string; name: string };
  export function probeDurationSec(filePath: string, exec?: typeof execFileSync): number;
  export function validateCreditsAudio(raw: unknown): string[];
  // + AudioClipCredit (kèm sha256) & CreditsAudioFile theo Mục 1.2
  ```
- **Các bước TDD:**
  - [ ] **Red:** Trong `build-audio-packs.test.ts` & `extensionTransport.test.ts`, thêm test: (1) đường dẫn 100/101 và 140..200 byte khớp `ENTRY_PATH` (`validate.ts:14`) round-trip qua `createTarArchive` → `unpackTarEntries`; vượt `200` ký tự, đoạn đơn `> 100` byte, tên trùng sau chuẩn hóa, hoặc checksum header sai đều ném lỗi; (2) `probeDurationSec` parse `"123.456\n"` → `123.46`, ném lỗi với `"N/A"`/`"0"`; (3) `buildAudioPacks` fail-fast khi `hasSourceAudio: true` mà thiếu thư mục nguồn, và chặn `audio-n4-exams` ở `public-open`; (4) `.tar` chứa `manifest.json` và `CREDITS-AUDIO.json` hợp lệ qua `validateCreditsAudio` với `sha256` khớp 1-1 mọi `.opus`. Trong `Flashcard.test.tsx`, test `Flashcard` truyền `packId="audio-n3-vocab"` và `entryKey="${word.id}.opus"` khi nhận `audioPackId="audio-n3-vocab"`, và test `ChoukaiPlayer` báo trạng thái chưa cài gói cục bộ thay vì gọi signed URL khi thiếu blob `audio-n4-exams`. Trong `pitch.test.ts`, test `normalizePitchLookupKey("～見ます (を)", "みます") === "見ます|みます"` và giữ Katakana `"コーヒー|コーヒー"`.
  - [ ] **Chạy test xác nhận FAIL:** `pnpm --filter @luyen/infra-scripts test -- src/build-audio-packs.test.ts` và `pnpm --filter @luyen/frontend test -- src/core/audio/pitch.test.ts`.
  - [ ] **Green:** Cài đặt `splitUstarPath` (dùng `Buffer.byteLength`, ghi `prefix` tại offset `345` trước khi tính checksum octal), `probeDurationSec`, `validateCreditsAudio`, guard profile `personal-study` cho `audio-n4-exams`, fail-fast thư mục thiếu; thêm `normalizePitchLookupKey` vào `pitch.ts`; cập nhật `EXTENSION_PACK_IDS`, `Flashcard.tsx` (`audioPackId?: ExtensionPackId`), `VocabularyPage.tsx` (`audioPackId={manifest.level === "n3" ? "audio-n3-vocab" : "audio-n4-vocab"}`).
  - [ ] **Chạy test xác nhận PASS & verify:**
    ```powershell
    pnpm --filter @luyen/infra-scripts test -- src/build-audio-packs.test.ts
    pnpm --filter @luyen/frontend test
    pnpm typecheck; pnpm check
    ```

#### Task 5: Pipeline Tầng 1 `audio-vocab` (`Kanji alive` + `TUFS MP3` + tách báo cáo Web Speech)
- **Ánh xạ Ticket:** `TK-05` | **Blocked by:** `TK-04`
- **Files:**
  - Create: `infra/scripts/src/vocab-audio-tier1.ts`
  - Test: `infra/scripts/src/vocab-audio-tier1.test.ts`, `frontend/src/adapters/audio/webAudioAdapter.test.ts`
  - Modify: `infra/scripts/src/build-audio-packs.ts` (thêm `buildVocabAudioTier1Pack` và nhánh CLI `--pack=audio-n4-vocab|audio-n3-vocab`)
  - Modify: `infra/scripts/package.json:11` (thêm script `audio:vocab:build`)
- **Interfaces:**
  ```ts
  // infra/scripts/src/vocab-audio-tier1.ts
  export function matchTier1AudioSources(
    vocab: ReadonlyArray<{ id: string; word: string; reading: string }>,
    kanjiAliveRows: readonly KanjiAliveExampleRow[],
    tufsRows: readonly TufsAudioRow[],
  ): {
    matched: MatchedClip[];
    unmatchedIds: string[];
    rejected: RejectedClip[];
    report: Tier1CoverageReport;
  };
  ```
- **Các bước TDD:**
  - [ ] **Red:** Tạo `infra/scripts/src/vocab-audio-tier1.test.ts`: (1) từ chối bản ghi `Kanji alive` chỉ khớp `word` mà khác `reading` (`開く|あく` vs `開く|ひらく`); (2) từ chối `TUFS` có `lang !== "ja"`, `formType === "sentence"`, hoặc license chứa `NC`/`ND`; (3) ưu tiên `Kanji alive` trước `TUFS`; (4) entry tar đúng `${word.id}.opus`, `report.packagedClipCount` chỉ cộng `kanjiAliveCount + tufsCount` (tách riêng ghi chú Web Speech `localService === true`), fail-fast nếu vượt `MAX_EXTENSION_BYTES`.
  - [ ] **Chạy test xác nhận FAIL:** `pnpm --filter @luyen/infra-scripts test -- src/vocab-audio-tier1.test.ts`.
  - [ ] **Green:** Cài đặt `infra/scripts/src/vocab-audio-tier1.ts` (dùng `normalizePitchLookupKey` từ `frontend/src/core/audio/pitch.ts`) và `buildVocabAudioTier1Pack` trong `build-audio-packs.ts` (gọi `ffmpeg` Opus 28 kbps mono `voip`, `probeDurationSec`, xuất `CREDITS-AUDIO.json` `CC-BY-4.0`).
  - [ ] **Chạy test xác nhận PASS & verify:**
    ```powershell
    pnpm --filter @luyen/infra-scripts test -- src/vocab-audio-tier1.test.ts
    pnpm --filter @luyen/frontend test -- src/adapters/audio/webAudioAdapter.test.ts
    pnpm typecheck
    ```

#### Task 6: Pipeline tùy chọn Tầng 2 `VOICEVOX Nemo` (ngoài `public-open`, sửa `heiban [0]` & duyệt mù 30–50 mẫu)
- **Ánh xạ Ticket:** `TK-06` | **Blocked by:** `TK-05`, `TK-07`
- **Files:**
  - Create: `infra/scripts/src/voicevox-nemo.ts`, `infra/scripts/src/nemo-spotcheck.ts`
  - Test: `infra/scripts/src/voicevox-nemo.test.ts`, `infra/scripts/src/nemo-spotcheck.test.ts`
- **Interfaces:**
  ```ts
  // infra/scripts/src/voicevox-nemo.ts
  export function assertLocalNemoEndpoint(url: string): URL;
  export function applyPitchToAudioQuery(query: NemoAudioQuery, downstep: number): NemoAudioQuery;
  export function verifyHeibanVsOdakaWithParticle(
    client: NemoHttpClient,
    reading: string,
    speakerId: number,
  ): Promise<{ heibanParticlePitch: number; odakaParticlePitch: number; distinguishable: boolean }>;

  // infra/scripts/src/nemo-spotcheck.ts (module duyệt mù duy nhất dùng chung với Task 19)
  export type HardCaseCategory =
    | "long-vowel" | "sokuon" | "masu-form" | "homograph" | "heiban-vs-odaka";
  export interface BlindReviewSheet {
    schemaVersion: 1;
    engine: "voicevox-nemo";
    reportLabel: "Mẫu spot-check";
    minSamples: 30;
    maxSamples: 50;
    speakerId: number;
    synthConfigHash: string; // khóa cấu hình giọng/tốc độ/pitch lúc sinh
    minPassRate: number;
    reviewer?: string;
    reviewedAt?: string;
    samples: Array<{
      sampleId: string; word: string; reading: string;
      category: HardCaseCategory; audioFile: string;
      clipSha256: string; // khóa chặt với byte .opus đóng gói
      verdict?: "pass" | "fail"; notes?: string;
    }>;
  }
  export function selectSpotCheckSample(candidates: readonly SpotCheckCandidate[], count?: number): BlindReviewSheet;
  export function validateBlindReviewSheet(sheet: BlindReviewSheet, actualClipHashes: ReadonlyMap<string, string>): { ok: boolean; errors: string[]; passRate: number };
  ```
- **Các bước TDD:**
  - [ ] **Red:** Trong `voicevox-nemo.test.ts`: (1) `assertLocalNemoEndpoint("https://api.example.com")` ném lỗi, `http://127.0.0.1:50121` hợp lệ, mọi request đều đặt `redirect: "error"` chặn chuyển hướng ra ngoài loopback; (2) `buildNemoTier2Pack` ném lỗi nếu `profile === "public-open"` hoặc `!acceptNemoTerms`; (3) với `さくら` (`downstep = 0`, `moraCount = 3`), `applyPitchToAudioQuery` đặt `accent_phrases[0].accent = 3` (dữ liệu học giữ `0`), gọi `/audio_query → /mora_pitch → /synthesis` và **bắt buộc dùng chính mảng `AccentPhrase` trả về từ `/mora_pitch`** cho `/synthesis`; (4) `verifyHeibanVsOdakaWithParticle` phân biệt F0 trợ từ `が`. Trong `nemo-spotcheck.test.ts`: test từ chối `< 30` mẫu, trùng mẫu, thiếu bất kỳ nhóm nào trong 5 `HardCaseCategory`, thiếu `reviewer`/`reviewedAt`, lệch `clipSha256` sau tái sinh, mẫu chưa chấm `verdict`, hoặc tỷ lệ đạt dưới `minPassRate`; kiểm `CREDITS-AUDIO.json` và `NOTICE-VOICEVOX-NEMO.txt` chứa `機械学習での利用` và `https://voicevox.hiroshiba.jp/nemo/term/`.
  - [ ] **Chạy test xác nhận FAIL:** `pnpm --filter @luyen/infra-scripts test -- src/voicevox-nemo.test.ts src/nemo-spotcheck.test.ts`.
  - [ ] **Green:** Triển khai `voicevox-nemo.ts` và `nemo-spotcheck.ts` (hỗ trợ subcommand `generate` và `verify`).
  - [ ] **Chạy test xác nhận PASS & verify:**
    ```powershell
    pnpm --filter @luyen/infra-scripts test -- src/voicevox-nemo.test.ts src/nemo-spotcheck.test.ts
    pnpm typecheck
    ```

#### Task 7: Pitch Accent `word|reading` + OJAD `〜ます` `[n-1]`, UI `Dạng từ điển` & Schema Choukai N3
- **Ánh xạ Ticket:** `TK-07` | **Blocked by:** `TK-04`
- **Files:**
  - Modify: `infra/scripts/src/build-pitch-pack.ts:12-84` (hỗ trợ nguồn danh mục từ vựng tùy biến để build được từ checkout công khai không có N4 Minna)
  - Modify: `infra/scripts/src/dict-pack.ts:242-253` (dùng chung bộ đọc pitch tương thích cả mảng `number[]` cũ lẫn `PitchEntry` mới)
  - Modify: `frontend/src/core/audio/pitch.ts:1-69` (bổ sung `PitchEntry`, `extractPitchDownsteps`, và kiểm chặt `0 <= downstep <= n` trong `computePitchContour` trả `[]` thay vì biến thành `0`)
  - Modify: `frontend/src/components/audio/PitchBadge.tsx:4-57`
  - Modify: `frontend/src/components/vocabulary/Flashcard.tsx:34-50,212-218`
  - Modify: `frontend/src/pages/VocabularyPage.tsx:108-145,349-352,708-719`
  - Modify: `frontend/src/components/lookup/WordLookupHost.tsx:128-136`, `frontend/src/core/reader/localReader.ts:90-105` (ưu tiên khớp cặp `(word, reading)`)
  - Create: `infra/scripts/src/choukai-n3-schema.ts` *(chỉ schema + validator + fixture; nội dung & thu âm 5 dạng hoãn sang milestone riêng)*
  - Test: `infra/scripts/src/build-pitch-pack.test.ts:1-17`, `infra/scripts/src/choukai-n3-schema.test.ts`, `frontend/src/core/audio/pitch.test.ts:1-43`
- **Interfaces:**
  ```ts
  // infra/scripts/src/build-pitch-pack.ts
  export function deriveMasuPitch(
    word: string,
    reading: string,
    meta?: { isPoliteMasuVerb?: boolean; dictForm?: string },
  ): PitchEntry | null;
  export function parseWiktionaryTokyoPitch(jsonl: string, allowedKeys: Set<string>): Map<string, PitchEntry>;
  // infra/scripts/src/choukai-n3-schema.ts
  export function validateChoukaiN3Exam(raw: unknown): { ok: boolean; errors: string[] };
  ```
- **Các bước TDD:**
  - [ ] **Red:** Trong `build-pitch-pack.test.ts`: test `deriveMasuPitch("食べます", "たべます", { isPoliteMasuVerb: true })` → `[3]`, `deriveMasuPitch("勉強します", "べんきょうします", { isPoliteMasuVerb: true })` → `[6]` (7 mora), kiểm `見ます` (thiếu `wordType` trong N4), và bắt buộc trả `null` cho 3 động từ nguyên thể N3 tận cùng `ます` (`冷ます`, `だます`, `覚ます`), `増す`/`ます`, `食べません`, `夢を見ます`; test `parseWiktionaryTokyoPitch` lọc bỏ `Osaka`/`Kyoto`/`Keihan`; test `dict-pack.ts` đọc được gói `PitchEntry` mới. Trong `frontend`: test `computePitchContour("はし", 99)` trả `[]` (không biến thành `0` heiban); test Flashcard, `WordLookupHost` và `localReader` đều phân biệt `開く|あく` vs `開く|ひらく`, và `PitchBadge` hiển thị `Dạng từ điển · 見る [1]`. Trong `choukai-n3-schema.test.ts`: test đủ 5 Mondai, Mondai 4 bắt buộc `illustrationPath` + `altVi`, Mondai 5 đúng 3 lựa chọn, nhãn `"Bài luyện mô phỏng N3"`, từ chối URL `jlpt.jp`.
  - [ ] **Chạy test xác nhận FAIL:** `pnpm --filter @luyen/infra-scripts test -- src/build-pitch-pack.test.ts src/choukai-n3-schema.test.ts`.
  - [ ] **Green:** Triển khai `deriveMasuPitch`, `parseUniDicAccent`, `parseWiktionaryTokyoPitch`, ưu tiên `Kanjium → UniDic aType → Wiktionary Tokyo → OJAD 〜ます → dictionary-form` trong `build-pitch-pack.ts` (`--level=n4|n3`); xóa sạch `byWord` trong `VocabularyPage.tsx:349-352` và nạp `pitch-${manifest.level}`; cập nhật `PitchBadge.tsx` + `Flashcard.tsx`; cài đặt `choukai-n3-schema.ts`.
  - [ ] **Chạy test xác nhận PASS & verify:**
    ```powershell
    pnpm --filter @luyen/infra-scripts test -- src/build-pitch-pack.test.ts src/choukai-n3-schema.test.ts
    pnpm --filter @luyen/frontend test
    pnpm typecheck; pnpm check
    ```

---

### Phân hệ 3: Từ điển Nhật–Việt 2 lớp (`dict-javi-core`), `search.ts` & Duyệt tay Hán Việt

#### Task 8: Schema `DictPack` v2, Validator tương thích ngược v1 & cập nhật đọc nghĩa tối thiểu để xanh `typecheck`
- **Ánh xạ Ticket:** `TK-08` | **Blocked by:** Không
- **Files:**
  - Modify: `frontend/src/core/dictionary/types.ts:1-44`
  - Modify: `frontend/src/core/dictionary/validate.ts:1-174`
  - Modify (tối thiểu để xanh `pnpm typecheck` ở Wave 1): `infra/scripts/src/dict-pack.ts:174-182`, `frontend/src/core/dictionary/search.ts:170-188`
  - Test: `frontend/src/core/dictionary/validate.test.ts` (Create)
- **Interfaces:** Tách kiểu đĩa `DictPackV1Raw`/`DictPackV2Raw` với kiểu đã chuẩn hóa `DictPack` (`schemaVersion: 1 | 2`, `legacyV1?: boolean`, `sensesVi?: DictSense[]`, `sensesEn?: DictSense[]`, `examples?: DictExample[]`, `jlptSource?: "tanos"`, `hanVietStatus?: "reviewed" | "legacy-unverified"`) theo Mục 1.4; thêm helper `formatEntryMeaning(entry)` dùng chung cho `search.ts` và `dict-pack.ts`.
- **Các bước TDD:**
  - [ ] **Red:** Tạo `frontend/src/core/dictionary/validate.test.ts`: (1) gói v2 chỉ có `sensesEn` hợp lệ; (2) gói v2 có `sensesVi` + `sensesEn` + `examples` (`talpco`, `CC-BY-4.0`) hợp lệ; (3) v2 `wiktionary-vi` thiếu `attribution.url`/`revision`/`shareAlike: true` bị từ chối; (4) rỗng cả `sensesVi` và `sensesEn` bị từ chối; (5) nguồn cấm (`jmdict-en-bridge`, `wiktionary-vi-reverse`) hoặc HTML/`\0` bị từ chối; (6) gói v1 cũ (`sensesVi: string[]`, không có `schemaVersion`) được chuẩn hóa sang v2-compatible với cờ `legacyV1: true` (không tự bịa `revision`/nguồn); (7) mục v1 tiếng Việt và mục v2 chỉ có tiếng Anh đều chạy sạch qua `search.ts`; (8) `minnaCrossCheckPassRate: null` + `minnaCrossCheckStatus: "unmeasured"` hợp lệ.
  - [ ] **Chạy test xác nhận FAIL:** `pnpm --filter @luyen/frontend test -- src/core/dictionary/validate.test.ts`.
  - [ ] **Green:** Cập nhật `types.ts`, tách `validateV1Entry` / `validateV2Entry` trong `validate.ts`, cập nhật tối thiểu phần đọc/ghi nghĩa ở `search.ts:172` và `dict-pack.ts:179` qua helper chung để toàn bộ monorepo xanh `pnpm typecheck` ngay tại Wave 1.
  - [ ] **Chạy test xác nhận PASS & verify:**
    ```powershell
    pnpm --filter @luyen/frontend test -- src/core/dictionary/validate.test.ts
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm typecheck
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm --filter @luyen/frontend check
    ```

#### Task 9: Cải tổ `infra/scripts/src/dict-pack.ts` & QA 3 phép đo độc lập
- **Ánh xạ Ticket:** `TK-09` | **Blocked by:** `TK-08`
- **Files:**
  - Modify: `infra/scripts/src/dict-pack.ts:1-329`
  - Test: `infra/scripts/src/dict-pack.test.ts:1-89`
- **Interfaces:**
  ```ts
  export interface RejectedSenseLog {
    entryId: string; word: string; lang: "vi" | "en"; rawText: string;
    reason: "empty-sense" | "html-or-null-byte" | "placeholder-or-garbled"
      | "untranslated-english" | "disallowed-bridge-or-reverse-source"
      | "disallowed-license" | "missing-wiktionary-attribution";
  }
  export interface SemanticAuditReport {
    accepted: DictEntry[];
    rejected: Array<{ id: string; word: string; reason: string }>;
    rejectedSenses: RejectedSenseLog[];
    minnaOverlapCount: number;
    minnaCrossCheckPassRate: number | null;
    minnaCrossCheckStatus: "measured" | "unmeasured";
    minnaMismatchWarnings: Array<{ word: string; dictVi: string; minnaVi: string }>;
    coverageN4: DictCoverageMetric;
    coverageN3: DictCoverageMetric;
    humanReviewedSenses: Record<string, number>;
    stratifiedSample: { sampleSize: number; verifiedCorrect: number; accuracy: number | null; status: "measured" | "unmeasured" };
  }
  ```
- **Các bước TDD:**
  - [ ] **Red:** Trong `infra/scripts/src/dict-pack.test.ts`: (1) `minnaOverlapCount === 0` trả `minnaCrossCheckPassRate: null` và `minnaCrossCheckStatus: "unmeasured"`; (2) chặn nguồn `jmdict-en-bridge`, `en-wikt-bridge`, `wiktionary-vi-reverse`, `mt-vi`, `tatoeba-vi`, giấy phép `NC`/`ND`; (3) mục có 1 nghĩa Việt sạch + 1 nghĩa tiếng Anh lọt vào `sensesVi` giữ nghĩa sạch và ghi `rejectedSenses`; (4) mục chỉ có `sensesEn` được chấp nhận; (5) hợp nhất fixture `JMdict` + `TUFS` + `vi.wiktionary` gốc + `TALPCo` (`examples` tách riêng) tạo gói v2 qua `validateDictPack`; (6) xuất đủ 3 khối chỉ số QA độc lập.
  - [ ] **Chạy test xác nhận FAIL:** `pnpm --filter @luyen/infra-scripts test -- src/dict-pack.test.ts`.
  - [ ] **Green:** Cài đặt `filterSensesVi`/`filterSensesEn`, chặn nguồn bẩn, sửa `dict-pack.ts:260-264` (hỗ trợ chạy từ checkout công khai không có `infra/content/n4/vocabulary.json`), dùng `${word}|${reading}` tìm ứng viên rồi khớp thêm sense/POS/tự–tha cho TUFS, tính `coverageN4`/`coverageN3`/`humanReviewedSenses`/`stratifiedSample` (kèm mẫu số khi `"unmeasured"`), chỉ gắn `jlptSource: "tanos"` khi có bằng chứng nguồn Tanos, xuất `infra/extensions-dist/dict-javi-core.json.gz` (`schemaVersion: 2`) và chạy `validateDictPack` trước khi ghi đĩa.
  - [ ] **Chạy test xác nhận PASS & verify:**
    ```powershell
    pnpm --filter @luyen/infra-scripts test -- src/dict-pack.test.ts
    pnpm --filter @luyen/infra-scripts typecheck; pnpm --filter @luyen/infra-scripts check
    ```

#### Task 10: Sửa ranking & hiệu năng `search.ts` (`p95 < 50 ms`) + UI nhãn nguồn 2 lớp
- **Ánh xạ Ticket:** `TK-10` | **Blocked by:** `TK-08`
- **Files:**
  - Modify: `frontend/src/core/dictionary/search.ts:13-268`
  - Modify: `frontend/src/components/dictionary/GlobalSearchDialog.tsx:40-169`
  - Modify: `frontend/src/components/lookup/WordLookupHost.tsx:128-220,304-352` (truyền `meaningLang` sang sổ tay & cloze để không gắn nhầm nghĩa tiếng Anh vào `meaningVi`)
  - Modify: `frontend/src/pages/QuickLookupPage.tsx:325-350` (hiển thị nhãn `Tiếng Anh · JMdict` / `Nguồn Wiktionary`, giữ nguyên phạm vi cấm `opener:` trên cửa sổ `quick-lookup`)
  - Test: `frontend/src/core/dictionary/search.test.ts:1-62`, `GlobalSearchDialog.test.tsx:82-132`, `WordLookupHost.test.tsx:117-197`, `QuickLookupPage.test.tsx`
- **Interfaces:**
  ```ts
  // frontend/src/core/dictionary/search.ts
  export interface UnifiedSearchHit {
    id: string; source: UnifiedSearchSource; primary: string; reading?: string;
    hanViet?: string; meaning: string; meaningLang?: "vi" | "en";
    sensesVi?: DictSense[]; sensesEn?: DictSense[]; examples?: DictExample[];
    jlpt?: DictEntry["jlpt"]; // chuyển tiếp cho Task 13 (localReader.ts)
    lesson?: number; pitch?: number[]; wordClass?: WordClass;
    rankScore: number; route?: { to: string; params?: Record<string, string> };
  }
  ```
- **Các bước TDD:**
  - [ ] **Red:** Trong `search.test.ts`: (1) `dict-ext` exact-match (`800`) đứng trên `minna` prefix (`600`); (2) mục chỉ có `sensesEn` tìm được theo Kanji/Kana/Romaji/Anh và trả `meaningLang: "en"`; (3) chuyển tiếp `jlpt` từ `DictEntry` sang `UnifiedSearchHit`; (4) benchmark 42.000 mục (50 truy vấn đa dạng) đạt `p95 < 50 ms`. Trong `GlobalSearchDialog.test.tsx` & `WordLookupHost.test.tsx`: test badge `Tiếng Anh · JMdict`, `Nguồn Wiktionary` (link `https://vi.wiktionary.org/...`, phiên bản, `CC-BY-SA-4.0`), và ví dụ `TALPCo` (`CC-BY-4.0`).
  - [ ] **Chạy test xác nhận FAIL:** `pnpm --filter @luyen/frontend test -- src/core/dictionary/search.test.ts src/components/dictionary/GlobalSearchDialog.test.tsx src/components/lookup/WordLookupHost.test.tsx`.
  - [ ] **Green:** Sửa thang điểm (`1000 / 800 / 600 / 350 / 300 / 150`, tie-breaker `+20` cho `sensesVi`), tối ưu `search()` (tách dựng index khỏi truy vấn + gom 6 bucket trên `exactMap` O(1) và tiền lọc nhanh cho prefix/contains/kana/romaji/Anh), chuyển tiếp `jlpt` + `jlptSource` + `meaningLang`; trích xuất `DictSourceBadges` dùng chung cho `GlobalSearchDialog.tsx`, `WordLookupHost.tsx` và `QuickLookupPage.tsx` (parse chặt `new URL(url)`: bắt buộc `protocol === "https:"`, `hostname === "vi.wiktionary.org"`, không credentials, pathname bắt đầu bằng `/wiki/` hoặc `/w/index.php`), hiển thị tối đa 2 ví dụ `TALPCo`.
  - [ ] **Chạy test xác nhận PASS & verify:**
    ```powershell
    pnpm --filter @luyen/frontend test -- src/core/dictionary/search.test.ts src/components/dictionary/GlobalSearchDialog.test.tsx src/components/lookup/WordLookupHost.test.tsx
    pnpm --filter @luyen/frontend typecheck; pnpm --filter @luyen/frontend check
    ```

#### Task 11: Quy trình duyệt tay Hán Việt cấp từng chữ Kanji & Chặn ghép máy móc *kunyomi*/*ateji*
- **Ánh xạ Ticket:** `TK-11` | **Blocked by:** `TK-08`, `TK-09`, `TK-10`
- **Files:**
  - Create: `infra/scripts/src/hanviet-candidates.ts`
  - Test: `infra/scripts/src/hanviet-candidates.test.ts` (Create), `infra/scripts/src/dict-pack.test.ts`, `frontend/src/components/lookup/WordLookupHost.test.tsx:117-197`
  - Modify: `infra/scripts/src/dict-pack.ts:183-189`
  - Modify: `frontend/src/components/lookup/WordLookupHost.tsx:58-67,140-141` (chỉ ưu tiên `primaryHit.hanViet` khi `hanVietStatus === "reviewed"`, không để dữ liệu v1 chưa duyệt đè lên `deriveHanViet`)
- **Interfaces:**
  ```ts
  // infra/scripts/src/hanviet-candidates.ts
  export interface HanVietCandidateRow {
    kanji: string; codePoint: string;
    unihanCandidates: string[]; kanjidic2Candidates: string[];
    agreed: boolean; status: "pending_review";
  }
  export interface ReviewedHanVietEntry {
    kanji: string; hanViet: string; status: "reviewed";
    reviewedBy: string; reviewedAt: string;
    sourceBasis: Array<"curriculum" | "unihan-kVietnamese" | "kanjidic2-vietnam">;
  }
  export function parseUnihanVietnamese(content: string): Map<string, string[]>;
  export function parseKanjidic2Vietnamese(xml: string): Map<string, string[]>;
  export function buildHanVietReviewQueue(params: {
    targetKanji: readonly string[];
    curriculumReviewed: ReadonlyMap<string, string>;
    unihanMap: ReadonlyMap<string, string[]>;
    kanjidic2Map: ReadonlyMap<string, string[]>;
    sourceNames?: readonly string[];
  }): HanVietCandidateRow[];
  ```
- **Các bước TDD:**
  - [ ] **Red:** Trong `hanviet-candidates.test.ts`: parse `U+98DF\tkVietnamese\tthực` và `<reading r_type="vietnam">thực</reading>`, bỏ qua chữ đã có trong `curriculumReviewed`, gắn đúng `agreed: true/false`, ném lỗi nếu tham chiếu `KanjiDictVN`. Trong `dict-pack.test.ts`: từ chối gắn `hanViet` khi chưa có `hanVietStatus: "reviewed"` hoặc mục có `ateji`/`gikun`/okurigana. Trong `WordLookupHost.test.tsx`: giữ Hán Việt cho chữ đơn (`見`) và từ ghép có trong `pack.compounds`, nhưng **không** ghép máy móc cho `食べる`, `今日`, `大人`.
  - [ ] **Chạy test xác nhận FAIL:** `pnpm --filter @luyen/infra-scripts test -- src/hanviet-candidates.test.ts src/dict-pack.test.ts` và `pnpm --filter @luyen/frontend test -- src/components/lookup/WordLookupHost.test.tsx`.
  - [ ] **Green:** Triển khai `hanviet-candidates.ts`, bổ sung guard Hán Việt trong `dict-pack.ts:183-189`, sửa `deriveHanViet` trong `WordLookupHost.tsx:58-67`.
  - [ ] **Chạy test xác nhận PASS & verify:**
    ```powershell
    pnpm --filter @luyen/infra-scripts test -- src/hanviet-candidates.test.ts src/dict-pack.test.ts
    pnpm --filter @luyen/frontend test -- src/components/lookup/WordLookupHost.test.tsx
    pnpm typecheck; pnpm check
    ```

---

### Phân hệ 4: WASM Tokenizer thuần `BSD-3-Clause`, Vá SUW & Sửa nhãn JLPT

#### Task 12: Nạp CSV `UniDic CWJ 2.1.2 kana-accent`, bổ trợ từ ghép & khóa `BSD-3-Clause`
- **Ánh xạ Ticket:** `TK-12` | **Blocked by:** `TK-01`
- **Files:**
  - Create: `infra/scripts/src/tokenizer-unidic.ts`
  - Modify: `infra/scripts/src/tokenizer-pack.ts:9-49,63-169,171-209`
  - Test: `infra/scripts/src/tokenizer-pack.test.ts:1-115`
- **Interfaces:**
  ```ts
  // infra/scripts/src/tokenizer-pack.ts
  export const TOKENIZER_PAYLOAD_FORMAT_V2 = "bsd3-unidic-compact-v2" as const;
  export interface TokenizerDictPayload {
    format: typeof TOKENIZER_PAYLOAD_FORMAT_V2;
    license: typeof TOKENIZER_ALLOWED_LICENSE;
    dictionaryName: string;
    sourcePinnedSha256: string;
    noticeText: string;
    entries: TokenizerDictEntry[]; // không có trường jlpt
  }

  // infra/scripts/src/tokenizer-unidic.ts
  export interface CompoundSupplementEntry {
    surface: string; readingKatakana: string; baseForm: string;
    pos: string; pitch?: number[]; tier: "curriculum" | "naist-jdic";
  }
  export function assertPinnedFileSha256(bytes: Uint8Array, expectedSha256: string, label: string): void;
  export function parseUniDicCsv(csvText: string): TokenizerDictEntry[];
  export function parseNaistJdicCompoundsCsv(csvText: string): CompoundSupplementEntry[];
  export function mergeTokenizerEntries(input: {
    curriculumCompounds: readonly CompoundSupplementEntry[];
    naistCompounds: readonly CompoundSupplementEntry[];
    unidicEntries: readonly TokenizerDictEntry[];
  }): TokenizerDictEntry[];
  ```
- **Các bước TDD:**
  - [ ] **Red:** Trong `tokenizer-pack.test.ts`: (1) `NOTICE_TOKENIZER_BSD3_TEXT` và `descriptionVi` không chứa `/ipadic/i`, có `UniDic Consortium` + `BSD-3-Clause`; (2) `validateTokenizerDictPayload` với `v2` ném lỗi nếu entry có trường `jlpt`; (3) test bằng hàng CSV thật của `UniDic CWJ 2.1.2 kana-accent` (chỉ số zero-based sau 4 cột đầu: `21`=`kana`/`f[17]`, `13`=`pron`/`f[9]` bị cấm, `27`=`aType`/`f[23]`) kiểm 4 mẫu (`東京 → トウキョウ`, `先生 → センセイ`, `お母さん → オカアサン`, `コーヒー → コーヒー`, `aType="0,2"` → `[0, 2]`, `kana="*"` bị bỏ qua) **và** hàng CSV thật của `NAIST-jdic 0.6.3b` (`EUC-JP`, `%f[7]`, dấu nháy); (4) `assertPinnedFileSha256` kiểm tên archive + SHA-256 độc lập cho từng nguồn (ném lỗi khi hash lệch); (5) `mergeTokenizerEntries` ưu tiên `curriculum > naist-jdic > unidic` mà không so `cost` chéo.
  - [ ] **Chạy test xác nhận FAIL:** `pnpm --filter @luyen/infra-scripts test -- src/tokenizer-pack.test.ts`.
  - [ ] **Green:** Triển khai `tokenizer-unidic.ts` (khóa cứng `UNIDIC_COL_POS1 = 4`, `UNIDIC_COL_LEMMA = 11`, `UNIDIC_COL_KANA = 21`, `UNIDIC_COL_ATYPE = 27`, cấm cột `13` `pron`); cập nhật `tokenizer-pack.ts` xóa `IPADIC`, bỏ `jlpt` khỏi `TokenizerDictEntry`, nâng format `v2`, thêm kiểm tra cấm `IPADIC` trong `assertBsd3LicenseAndNotice`.
  - [ ] **Chạy test xác nhận PASS & verify:**
    ```powershell
    pnpm --filter @luyen/infra-scripts test -- src/tokenizer-pack.test.ts
    pnpm --filter @luyen/infra-scripts typecheck; pnpm --filter @luyen/infra-scripts check
    ```

#### Task 13: Vá `tokenizer.worker.ts` (Kanji lạ & từ ghép) và sửa nhãn JLPT trong `localReader.ts` + `LocalReaderPage.tsx`
- **Ánh xạ Ticket:** `TK-13` | **Blocked by:** `TK-10`, `TK-12`
- **Files:**
  - Modify: `frontend/src/adapters/worker-bridge/tokenizer.worker.ts:23-36,82-135,137-200`
  - Modify: `frontend/src/core/reader/localReader.ts:19-26,69-120`
  - Modify: `frontend/src/pages/LocalReaderPage.tsx:61-66,158-183,205-256,406-426`
  - Test: `frontend/src/adapters/worker-bridge/tokenizerClient.test.ts:214-306`, `frontend/src/core/reader/localReader.test.ts:62-142`, `frontend/src/pages/LocalReaderPage.test.tsx:133-194`
- **Interfaces:** `JlptBand`, `TokenLevelBadge`, `AnnotatedToken` theo Mục 1.5 (đọc `hit.jlpt` đã được `Task 10` chuyển tiếp trong `UnifiedSearchHit`).
- **Các bước TDD:**
  - [ ] **Red:** (1) Trong `tokenizerClient.test.ts`: nạp payload `bsd3-unidic-compact-v2` chứa cả mảnh SUW và từ ghép, tokenize `"東京の図書館で日本語とコーヒーを学ぶ。鬱病"` và `"鬱図書館"` → kiểm `図書館` và `日本語` giữ 1 token, `鬱病` trả `readingHiragana: ""`, `鬱図書館` tách thành `鬱` (`readingHiragana: ""`) + `図書館` (`としょかん`, không nuốt từ đã biết phía sau), từ cùng mặt chữ nhiều cách đọc ghi nhận mơ hồ thay vì để thứ tự file ghi đè im lặng trong `Map`, bỏ qua `jlpt` nếu lọt vào payload `v2`; (2) trong `localReader.test.ts`: `minna-vocab` (`lesson: 26`) → `jlptBand: "curriculum"`, `levelBadge: { kind: "curriculum", lesson: 26, label: "Bài 26 · Minna" }`; `dict-ext` có `jlpt: "n3"` + `jlptSource: "tanos"` → `levelBadge: { kind: "tanos-estimate", level: "n3", label: "N3 ước tính (Tanos)" }`; `dict-ext` thiếu `jlpt` hoặc thiếu `jlptSource` → `jlptBand: "none"`, `levelBadge: undefined`; Kanji lạ `readingHiragana: ""` → `ruby: undefined`; (3) trong `LocalReaderPage.test.tsx`: kiểm chú giải màu minh bạch nguồn gốc, `data-level-source`, `title`, và không render `<rt>` cho Kanji lạ.
  - [ ] **Chạy test xác nhận FAIL:** `pnpm --filter @luyen/frontend test -- src/adapters/worker-bridge/tokenizerClient.test.ts src/core/reader/localReader.test.ts src/pages/LocalReaderPage.test.tsx`.
  - [ ] **Green:** Sửa `tokenizer.worker.ts:104-200` (tránh ghi đè mơ hồ trong `Map`, tiến 1 ký tự ở nhánh OOV `KANJI_RUN_RE` để không nuốt từ đã biết phía sau, trả `readingHiragana: ""`, hỗ trợ `bsd3-unidic-compact-v2`); thay `resolveJlptBand` trong `localReader.ts` bằng `resolveTokenLevel(token, hits)` xóa sạch 2 nhánh ép `minna-* → "n4"` và `dict-ext → "n3-plus"`; cập nhật `LocalReaderPage.tsx` hiển thị `levelBadge`, chú giải Japan Foundation/JEES và truyền `reading: undefined` khi Kanji lạ.
  - [ ] **Chạy test xác nhận PASS & verify (gồm kiểm tĩnh SEC-E12-01):**
    ```powershell
    pnpm --filter @luyen/frontend test -- src/adapters/worker-bridge/tokenizerClient.test.ts src/core/reader/localReader.test.ts src/pages/LocalReaderPage.test.tsx
    pnpm --filter @luyen/frontend typecheck; pnpm --filter @luyen/frontend check
    ```

#### Task 14: Milestone v0.5+ (tách riêng): `lindera-wasm` (`MIT`) + từ điển rời cắt gọn + lớp gộp từ ghép (`compoundMerge.ts`)
- **Ánh xạ Ticket:** `TK-14` | **Blocked by:** `TK-12`, `TK-13` *(Milestone tách riêng, không chặn release `public-open` đợt này)*
- **Files:**
  - Create: `infra/scripts/src/tokenizer-lindera.ts`, `frontend/src/core/reader/compoundMerge.ts`
  - Modify: `frontend/src/core/extensions/types.ts` & `validate.ts` (bổ sung `ExtensionFormat` cho bundle WASM + dict rời), `frontend/src/adapters/extensions/dexieExtensionStore.ts:60-90`
  - Modify: `frontend/src/adapters/worker-bridge/tokenizer.worker.ts:4-21,72-89,258-349` (giao thức `init` phân biệt v1–v2)
  - Modify: `frontend/src/adapters/worker-bridge/tokenizerClient.ts:14-25,183-257` (giảm bản sao bộ nhớ khi transfer buffer)
  - Modify: `frontend/src/pages/LocalReaderPage.tsx:284-305`, `frontend/public/_headers` (chỉ mở `wasm-unsafe-eval` ở phạm vi hẹp nhất khi bật v0.5+)
  - Test: `infra/scripts/src/tokenizer-lindera.test.ts` (Create), `frontend/src/core/reader/compoundMerge.test.ts` (Create), `frontend/src/adapters/worker-bridge/tokenizerClient.test.ts:308-341`
- **Interfaces:**
  ```ts
  // frontend/src/core/reader/compoundMerge.ts
  export interface CompoundMergeRule {
    surface: string; readingHiragana: string; baseForm: string; pos: string; pitch?: number[];
  }
  export function mergeSuwCompounds(
    tokens: readonly MorphemeToken[],
    compounds: ReadonlyMap<string, CompoundMergeRule>,
    maxTokensPerCompound?: number, // mặc định 3
  ): MorphemeToken[];

  // frontend/src/adapters/worker-bridge/tokenizer.worker.ts
  export interface WasmTokenizerBundle {
    wasmBytes: Uint8Array; expectedWasmSha256: string;
    dictBytes: Uint8Array; expectedDictSha256: string;
    compoundsJsonBytes?: Uint8Array; expectedCompoundsSha256?: string;
  }
  ```
- **Các bước TDD:**
  - [ ] **Red:** (1) Trong `compoundMerge.test.ts`: gộp 2 token (`日本`+`語`, `図書`+`館`, `大学`+`生`, `留学`+`生`, `自動`+`車`) và 3 token (`お`+`母`+`さん` → `お母さん` / `おかあさん`), bảo toàn bất biến `merged.map(t => t.surface).join("") === rawTokens.map(t => t.surface).join("")`, không gộp qua khoảng trắng/dấu câu; (2) trong `tokenizerClient.test.ts`: xác minh SHA-256 độc lập cho `wasmBytes`, `dictBytes`, `compoundsJsonBytes` trong Worker (fail-closed khi thiếu/lệch), trích cột `kana`, chạy `mergeSuwCompounds` sau Viterbi, rơi về `wasm-unavailable` khi OOM; (3) trong `tokenizer-lindera.test.ts`: kiểm manifest v0.5+ khai báo `BSD-3-Clause` + ghi công `Lindera (MIT)`, không dùng `embedded://`, kiểm trần dung lượng `dict.bin <= 12 MB`.
  - [ ] **Chạy test xác nhận FAIL:** `pnpm --filter @luyen/frontend test -- src/core/reader/compoundMerge.test.ts` và `pnpm --filter @luyen/infra-scripts test -- src/tokenizer-lindera.test.ts`.
  - [ ] **Green:** Cài đặt `compoundMerge.ts`, `tokenizer-lindera.ts`, mở nhánh `WasmTokenizerBundle` trong `tokenizer.worker.ts` + `tokenizerClient.ts` + `LocalReaderPage.tsx` (giữ fallback v0.4.x compact JSON và giải phóng tài nguyên trong `dispose()`).
  - [ ] **Chạy test xác nhận PASS & verify:**
    ```powershell
    pnpm --filter @luyen/infra-scripts test -- src/tokenizer-pack.test.ts src/tokenizer-lindera.test.ts
    pnpm --filter @luyen/frontend test -- src/core/reader/compoundMerge.test.ts src/adapters/worker-bridge/tokenizerClient.test.ts src/core/reader/localReader.test.ts src/pages/LocalReaderPage.test.tsx
    pnpm typecheck; pnpm check
    ```

---

### Phân hệ 5: KanjiVG đa gói, Đồng bộ Bounding Box & Gói rời RADKFILE Phần 1

#### Task 15: KanjiVG đa gói (`N4` / `N3` / `Jōyō`), Fail-fast thiếu SVG & KANJIDIC2 `<grade>`
- **Ánh xạ Ticket:** `TK-15` | **Blocked by:** `TK-01`, `TK-04`
- **Files:**
  - Modify: `infra/scripts/src/kanjivg-pack.ts:28-34,487-564`
  - Modify: `frontend/src/core/extensions/types.ts:3-10` (thêm `"kanjivg-n3"`)
  - Modify: `frontend/src/adapters/extensions/kanjivgSource.ts:10-13` (thêm `"kanjivg-n3"` vào `KANJIVG_PACK_IDS`)
  - Test: `infra/scripts/src/kanjivg-pack.test.ts:1-76`, `frontend/src/adapters/extensions/kanjivgSource.test.ts` (Create)
- **Interfaces:**
  ```ts
  // infra/scripts/src/kanjivg-pack.ts
  export type KanjiVgPackId = "kanjivg-n4" | "kanjivg-n3" | "kanjivg-joyo";
  export interface ResolveTargetKanjiOptions {
    root: string; packId: KanjiVgPackId;
    kanjiListPath?: string; kanjidic2Path?: string;
    bunkachoJoyoPath?: string; // bắt buộc khi packId === "kanjivg-joyo" (so sánh tập code point 2.136 chữ)
  }
  export function parseJoyoFromKanjidic2(xml: string): string[];
  export function resolveTargetKanji(options: ResolveTargetKanjiOptions): string[];
  ```
- **Các bước TDD:**
  - [ ] **Red:** Trong `kanjivg-pack.test.ts`: (1) `parseJoyoFromKanjidic2` chỉ chọn `<grade>` ∈ `{1,2,3,4,5,6,8}`, bỏ qua `<grade>9</grade>`/`10` và chữ chỉ có `<jlpt>`; (2) `resolveTargetKanji` trả 118 chữ cho `kanjivg-n4`, 330 chữ cho `kanjivg-n3`, và ném lỗi khi `kanjivg-joyo` lệch danh sách Bunkacho; (3) `writeKanjiVgPack` ném lỗi fail-fast liệt kê chữ & codepoint khi thiếu `>= 1` tệp `.svg` và không tạo `.json.gz` dở dang; (4) `NOTICE_KANJIVG_TEXT` chứa `r20260714`, `kanjivg-20260714-main.zip`, `CC-BY-SA-3.0`, `JSON stroke paths`. Trong `kanjivgSource.test.ts`: test tải thứ tự `kanjivg-n4 → kanjivg-n3 → kanjivg-joyo`.
  - [ ] **Chạy test xác nhận FAIL:** `pnpm --filter @luyen/infra-scripts test -- src/kanjivg-pack.test.ts` và `pnpm --filter @luyen/frontend test -- src/adapters/extensions/kanjivgSource.test.ts`.
  - [ ] **Green:** Cài đặt `parseJoyoFromKanjidic2`, `resolveTargetKanji` (bắt buộc có `bunkachoJoyoPath` khi build `kanjivg-joyo`, so tập code point báo chữ thiếu/thừa), đặt đúng `level: packId === "kanjivg-n4" ? "n4" : packId === "kanjivg-n3" ? "n3" : "all"` tại `kanjivg-pack.ts:534`, gom lỗi thiếu SVG fail-fast, cập nhật `NOTICE_KANJIVG_TEXT` và CLI `--pack=kanjivg-n4|kanjivg-n3|kanjivg-joyo|all` trong `kanjivg-pack.ts`; thêm `"kanjivg-n3"` vào `EXTENSION_PACK_IDS` và `KANJIVG_PACK_IDS`.
  - [ ] **Chạy test xác nhận PASS & verify:**
    ```powershell
    pnpm --filter @luyen/infra-scripts test -- src/kanjivg-pack.test.ts
    pnpm --filter @luyen/frontend test -- src/adapters/extensions/kanjivgSource.test.ts
    pnpm typecheck; pnpm check
    ```

#### Task 16: Đồng bộ Bounding Box `kanjivg-pack.ts` ↔ `strokeMatcher.ts` & Test SVG thật
- **Ánh xạ Ticket:** `TK-16` | **Blocked by:** `TK-15`
- **Files:**
  - Modify: `frontend/src/core/kanji/kanjivgTypes.ts:38-44`
  - Modify: `frontend/src/core/kanji/strokeMatcher.ts:57-104`
  - Modify: `infra/scripts/src/kanjivg-pack.ts:189-194,196-460,462-485`
  - Modify: `frontend/src/adapters/extensions/kanjivgSource.ts:67-73`
  - Test: `infra/scripts/src/kanjivg-pack.test.ts`, `frontend/src/core/kanji/strokeMatcher.test.ts:1-138`, `frontend/src/adapters/extensions/kanjivgSource.test.ts`
- **Interfaces:** `StrokeCoordSpace = "viewbox-109" | "bbox-100"` trong `kanjivgTypes.ts` (Mục 1.6); `sampleSvgPathRaw(d: string, count?: number): Array<[number, number]>` trong `kanjivg-pack.ts`.
- **Các bước TDD:**
  - [ ] **Red:** (1) Trong `strokeMatcher.test.ts`, dùng đường dẫn `d` SVG KanjiVG thật của 5 chữ (`一`, `日`, `木`, `休`, `食`) cùng chữ 1 nét thẳng dọc `丨`: nét thuận chiều có dịch chuyển + phóng to + nhiễu tay ±3px đứng `#1` với `score > 0.85`; nét đảo chiều `[...stroke].reverse()` có `reversedScore < forwardScore - 0.15`; kiểm cả `一` và `丨` không sinh `NaN`/`Infinity`; (2) trong `kanjivgSource.test.ts`: validate vector hợp lệ trước khi đổi gói cũ, và gói cũ thiếu `coordSpace` (hoặc `"viewbox-109"`) được chuẩn hóa cả chữ một lần về `bbox-100` khi gọi `loadStrokeIndex()`.
  - [ ] **Chạy test xác nhận FAIL:** `pnpm --filter @luyen/frontend test -- src/core/kanji/strokeMatcher.test.ts src/adapters/extensions/kanjivgSource.test.ts`.
  - [ ] **Green:** Tách `sampleSvgPathRaw` trong `kanjivg-pack.ts`, gọi trực tiếp `normalizeDrawnStrokes(rawStrokes, 16)` (tái sử dụng `Math.max(width, height, 1e-6)` đã có tại `strokeMatcher.ts:92`, làm tròn `Math.round` về `0..100`) và gắn `coordSpace: "bbox-100"`; cập nhật `kanjivgSource.ts:23-73` kiểm vector hợp lệ và chuẩn hóa gói cũ một lần lúc nạp cache.
  - [ ] **Chạy test xác nhận PASS & verify:**
    ```powershell
    pnpm --filter @luyen/infra-scripts test -- src/kanjivg-pack.test.ts
    pnpm --filter @luyen/frontend test -- src/core/kanji/strokeMatcher.test.ts src/adapters/extensions/kanjivgSource.test.ts src/components/kanji-library/GenkoyoshiCanvas.test.tsx
    pnpm typecheck
    ```

#### Task 17: Gói rời `radicals-edrdg` (RADKFILE Phần 1) & UI *"Thành phần tra cứu"*
- **Ánh xạ Ticket:** `TK-17` | **Blocked by:** `TK-15`
- **Files:**
  - Create: `infra/scripts/src/radicals-pack.ts`, `frontend/src/core/kanji/radicalsTypes.ts`, `frontend/src/core/kanji/radicalsValidate.ts`, `frontend/src/adapters/extensions/radicalsSource.ts`, `frontend/src/components/kanji-library/RadicalLookupPanel.tsx`
  - Modify: `infra/scripts/package.json:10-18` (thêm `"radicals:build"`), `frontend/src/core/extensions/types.ts:3-10` (thêm `"radicals-edrdg"`), `frontend/src/pages/KanjiLibraryPage.tsx:70-125`
  - Test: `infra/scripts/src/radicals-pack.test.ts`, `frontend/src/core/kanji/radicalsValidate.test.ts`, `frontend/src/adapters/extensions/radicalsSource.test.ts`, `frontend/src/components/kanji-library/RadicalLookupPanel.test.tsx` (Create)
- **Interfaces:**
  ```ts
  // frontend/src/core/kanji/radicalsTypes.ts
  export interface LookupComponentEntry {
    symbol: string; strokes: number; kanji: string[];
    isKatakanaSubstitute?: boolean; noteVi?: string;
  }
  export interface RadicalsEdrdgPack {
    version: string; license: "CC-BY-SA-4.0";
    source: "EDRDG RADKFILE/KRADFILE Part 1";
    attribution: string; components: LookupComponentEntry[];
  }
  // frontend/src/adapters/extensions/radicalsSource.ts
  export function isRadicalsPackInstalled(): Promise<boolean>;
  export function loadRadicalsPack(): Promise<RadicalsEdrdgPack | null>;
  export function filterKanjiByComponents(pack: RadicalsEdrdgPack, selectedSymbols: readonly string[]): Set<string>;
  ```
- **Các bước TDD:**
  - [ ] **Red:** (1) `radicals-pack.test.ts`: chỉ nhận đúng member Phần 1 đã ghim SHA-256 từ archive EDRDG (`radkfile` / `kradfile`, kiểm đủ 253 thành phần trên tệp thật), gắn đúng `isKatakanaSubstitute: true` + `noteVi` cho `コ`, `マ`, `ノ`, `ン`, `ユ`, `ヨ`, `ハ`; ném lỗi fail-fast nếu tên tệp/nội dung chứa `RADKFILE2`, `KRADFILE2`, `Jim Rose`, tệp gộp, lệch SHA-256, hoặc ký tự giải mã lỗi `\uFFFD`; kiểm `NOTICE-RADICALS-EDRDG.txt` ghi `CC-BY-SA-4.0` và chỉ Phần 1; (2) `radicalsValidate.test.ts` + `radicalsSource.test.ts`: từ chối sai license/`strokes <= 0`, lọc giao tập Kanji khi chọn nhiều thành phần; (3) `RadicalLookupPanel.test.tsx`: tiêu đề ghi **"Thành phần tra cứu"** (không chứa `"214 bộ thủ"`/`"Khang Hi"`), hiện chú thích ký hiệu Katakana thay thế, và không crash khi chưa cài gói.
  - [ ] **Chạy test xác nhận FAIL:** `pnpm --filter @luyen/infra-scripts test -- src/radicals-pack.test.ts` và `pnpm --filter @luyen/frontend test -- src/core/kanji/radicalsValidate.test.ts src/adapters/extensions/radicalsSource.test.ts src/components/kanji-library/RadicalLookupPanel.test.tsx`.
  - [ ] **Green:** Cài đặt `radicals-pack.ts` (hỗ trợ UTF-8 và `TextDecoder("euc-jp")`), đăng ký `"radicals-edrdg"` vào `EXTENSION_PACK_IDS`, triển khai `radicalsTypes.ts`, `radicalsValidate.ts`, `radicalsSource.ts`, `RadicalLookupPanel.tsx` và gắn vào `KanjiLibraryPage.tsx`.
  - [ ] **Chạy test xác nhận PASS & verify:**
    ```powershell
    pnpm --filter @luyen/infra-scripts test -- src/radicals-pack.test.ts
    pnpm --filter @luyen/frontend test -- src/core/kanji/radicalsValidate.test.ts src/adapters/extensions/radicalsSource.test.ts src/components/kanji-library/RadicalLookupPanel.test.tsx
    pnpm typecheck; pnpm check
    ```

---

### Phân hệ 6: Ghi công, Cổng QA Gói thật & Cấu hình `graphify`

#### Task 18: Đồng bộ `NOTICE`, `AboutPage.tsx`, Tauri Allowlist Desktop+Mobile & Contract Tests
- **Ánh xạ Ticket:** `TK-18` | **Blocked by:** `TK-01`, `TK-04`, `TK-09`, `TK-12`, `TK-15`, `TK-17`
- **Files:**
  - Modify: `NOTICE:1-64`
  - Modify: `frontend/src/pages/AboutPage.tsx:48-92`
  - Modify: `desktop/src-tauri/capabilities/default.json:35-63`
  - Modify: `mobile/src-tauri/capabilities/default.json:35-51`
  - Test: `tests/mobile/android-release.test.mjs:119-132`, `tests/desktop/capability-contract.test.mjs:27-34`
- **Interfaces:** Danh sách 18 exact URL chuẩn trong `opener:allow-open-url` (sau phần tử OAuth Supabase), đồng bộ 1-1 giữa `AboutPage.tsx`, `desktop/src-tauri/capabilities/default.json` và `mobile/src-tauri/capabilities/default.json`:
  ```json
  [
    "https://www.edrdg.org/wiki/index.php/KANJIDIC_Project",
    "https://www.edrdg.org/wiki/index.php/JMdict-EDICT_Dictionary_Project",
    "https://github.com/scriptin/jmdict-simplified",
    "https://malindo.aa-ken.jp/TUFSOpenLgResources.html",
    "https://github.com/matbahasa/TALPCo",
    "https://github.com/kanjialive/kanji-data-media",
    "https://github.com/mifunetoshiro/kanjium",
    "https://kanjivg.tagaini.net/",
    "https://www.edrdg.org/pub/Nihongo/",
    "https://vi.wiktionary.org/",
    "https://kaikki.org/viwiktionary/",
    "https://clrd.ninjal.ac.jp/unidic/",
    "https://www.unicode.org/reports/tr38/#kVietnamese",
    "https://www.tanos.co.uk/jlpt/",
    "https://creativecommons.org/licenses/by-sa/4.0/",
    "https://creativecommons.org/licenses/by-sa/3.0/",
    "https://creativecommons.org/licenses/by/4.0/",
    "https://github.com/VanHuynh205/Luyen-JLPT/releases"
  ]
  ```
- **Các bước TDD:**
  - [ ] **Red:** Cập nhật `tests/mobile/android-release.test.mjs:119-132` theo 18 URL chuẩn; mở rộng `tests/desktop/capability-contract.test.mjs:27-34` và thêm test render `AboutPage.tsx` kiểm tra: (1) tập `opener:allow-open-url` của Desktop và Mobile giống hệt nhau; (2) mọi URL thực tế sau khi render `AboutPage.tsx` (bao gồm cả link động `href={nativeReleases}` tại dòng `111`) khớp 1-1 với allowlist (không wildcard lỏng lẻo, giữ nguyên phạm vi cấm `opener:` trên cửa sổ `quick-lookup`); (3) `NOTICE` và `AboutPage.tsx` có 0 lần xuất hiện `IPADIC` hay `KanjiDictVN`; (4) `NOTICE` ghi đủ `accents.txt`, `r20260714`, `Kanji alive`, `TUFS`, `TALPCo`, `UniDic CWJ 2.1.2`, `NAIST-jdic 0.6.3b`, `RADKFILE`, `tanos.co.uk`, `VOICEVOX Nemo`, và khớp `NOTICE_KANJIVG_TEXT`.
  - [ ] **Chạy test xác nhận FAIL:** `node --test tests/desktop/capability-contract.test.mjs tests/mobile/android-release.test.mjs`.
  - [ ] **Green:** Cập nhật `NOTICE:1-64`, `frontend/src/pages/AboutPage.tsx:48-92`, `desktop/src-tauri/capabilities/default.json:35-63`, `mobile/src-tauri/capabilities/default.json:35-51`.
  - [ ] **Chạy test xác nhận PASS & verify:**
    ```powershell
    node --test tests/desktop/capability-contract.test.mjs tests/mobile/android-release.test.mjs
    pnpm --filter @luyen/infra-scripts test
    pnpm typecheck; pnpm check
    ```

#### Task 19: Lắp ghép Catalog theo Profile, Cổng QA thực chứng trên gói thật (`qa-real-packs.ts`) & E2E Offline Flashcard
- **Ánh xạ Ticket:** `TK-19` | **Blocked by:** `TK-02`, `TK-05`, `TK-10`, `TK-13`, `TK-16`, `TK-18` *(không bị chặn bởi `TK-06` Nemo tùy chọn)*
- **Files:**
  - Create: `infra/scripts/src/qa-real-packs.ts` (kiêm lắp ghép & xác minh `extensions-index.json` theo profile từ các artifact thật đã dựng)
  - Modify: `frontend/public/_headers` (chỉ cập nhật `connect-src` nếu chốt URL phân phối ngoài `'self'`, khớp chính xác domain phân phối)
  - Modify: `infra/scripts/package.json:6-19` (thêm script `qa:real-packs`)
  - Modify: `tests/web/audio-choukai.spec.ts:205-236` (và bổ sung smoke kiểm tra `/tu-doc`, `/tra-nhanh`)
  - Test: `infra/scripts/src/qa-real-packs.test.ts` (Create)
- **Interfaces:**
  ```ts
  // infra/scripts/src/qa-real-packs.ts
  export const DICT_P95_BUDGET_MS = 50;
  export const TOKENIZER_P95_BUDGET_MS = 150;
  export interface LatencyStats {
    sampleCount: number; indexBuildMs: number; p50Ms: number; p95Ms: number; p99Ms: number;
    thresholdMs: number; passed: boolean;
  }
  export interface RealPackQaReport {
    generatedAt: string;
    catalogVerified: boolean;
    dict?: { sha256: string; sizeBytes: number; entryCount: number; stats: LatencyStats };
    tokenizer?: { sha256: string; sizeBytes: number; entryCount: number; inputChars: number; stats: LatencyStats };
    nemoSpotCheck?: { ok: boolean; passRate: number; errors: string[] }; // chỉ chạy khi truyền --nemo-spotcheck
    passed: boolean;
  }
  ```
- **Các bước TDD:**
  - [ ] **Red:** (1) Tạo `qa-real-packs.test.ts`: kiểm lắp ghép `extensions-index.json` fail-fast khi thiếu artifact bắt buộc hoặc lệch SHA-256/URL ngoài CSP; kiểm `computePercentile`, tách `indexBuildMs` khỏi `p95Ms` của `search()` (tập query exact/prefix/contains/kana/romaji/Anh), đo tokenizer trên đầu vào `5.000` ký tự, fail-fast khi dict p95 `>= 50 ms`, tokenizer p95 `>= 150 ms`, gói `> 104_857_600` bytes, hoặc `--nemo-spotcheck` fail qua `validateBlindReviewSheet`; (2) mở rộng `tests/web/audio-choukai.spec.ts:205-236`: cài gói Opus thật (`manifest.json` + `<wordId>.opus` + `CREDITS-AUDIO.json`) vào store, mở `/tu-vung` khi online (vì Playwright đặt `serviceWorkers: "block"`), sau đó bật `await page.context().setOffline(true)` ngay trước khi bấm `flashcard.speak_button`, xác nhận phát đúng nguồn `blob:`/`offline-opus` với 0 network request mới, giữ `aria-pressed="true"`, và khôi phục `setOffline(false)` trong `finally`; thêm kiểm tra đích cho `/tu-doc` và `/tra-nhanh`.
  - [ ] **Chạy test xác nhận FAIL:** `pnpm --filter @luyen/infra-scripts test -- src/qa-real-packs.test.ts`.
  - [ ] **Green:** Cài đặt `qa-real-packs.ts` (warm-up 5 lượt + tối thiểu 200 truy vấn thật trên artifact `dict-javi-core.json.gz` và `tokenizer-wasm`, xác minh catalog + cài thử 1 gói thật), hoàn thiện E2E offline trong `audio-choukai.spec.ts`.
  - [ ] **Chạy test xác nhận PASS & verify (bắt buộc gọi `qa:real-packs` trực tiếp trên byte phát hành):**
    ```powershell
    pnpm --filter @luyen/infra-scripts test
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm packs:build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm packs:verify
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm --filter @luyen/infra-scripts qa:real-packs
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm packs:gate:public-open
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    pnpm e2e:web audio-choukai.spec.ts
    ```

#### Task 20: Cấu hình `.graphifyignore` loại trừ `infra/content/` và `infra/packs/`
- **Ánh xạ Ticket:** `TK-20` | **Blocked by:** Không
- **Files:**
  - Create: `.graphifyignore`
  - Modify: `.github/workflows/ci.yml:28-35` (thêm `tests/repo/graphify-ignore.test.mjs` vào danh sách `node --test`)
  - Test: `tests/repo/graphify-ignore.test.mjs` (Create)
- **Interfaces:** Nội dung `.graphifyignore` ở gốc repo (chuẩn gitignore syntax, không dùng `.graphifyinclude`):
  ```gitignore
  # Generated & large data directories excluded from graphify AST/semantic indexing
  infra/content/
  infra/packs/
  frontend/public/packs/
  infra/dataset_n4_minnanihongo/
  infra/dataset_n3/
  infra/dataset_n4_exams/
  infra/de_jlptn4/
  infra/de_jlptn4_2/
  playwright-report/
  test-results/
  ```
- **Các bước TDD:**
  - [ ] **Red:** Tạo `tests/repo/graphify-ignore.test.mjs` chạy độc lập trên checkout CI sạch (không đọc `graphify-out/.graphify_python`) khẳng định tồn tại `.graphifyignore` ở gốc repo chứa `infra/content/`, `infra/packs/`, `frontend/public/packs/`, và không tồn tại `.graphifyinclude`.
  - [ ] **Chạy test xác nhận FAIL:** `node --test tests/repo/graphify-ignore.test.mjs`.
  - [ ] **Green:** Tạo `.graphifyignore` ở gốc repo theo đúng nội dung trên và đăng ký `tests/repo/graphify-ignore.test.mjs` trong `ci.yml`.
  - [ ] **Chạy test xác nhận PASS (CI sạch):**
    ```powershell
    node --test tests/repo/graphify-ignore.test.mjs
    ```
  - [ ] **Thao tác máy dev cục bộ (tùy chọn khi có `graphify` CLI):** kiểm tra `graphify.detect.detect(Path("."))` trả 0 tệp trong `infra/content/` và `infra/packs/`, sau đó chạy `graphify update .`.

---

## 4. Execution Handoff

Kế hoạch đã qua 2 vòng phản biện với GPT 6.2 Astra High, được kiểm chứng độc lập trên mã nguồn thực tế và sẵn sàng bước vào Wave 1 sau khi người dùng duyệt. Có 2 cách thực thi chính:

1. **Thực thi theo Đợt bằng Subagent song song (`subagent-driven-development`):** Chạy theo thứ tự `Wave 1 → Wave 2 → Wave 3 → Wave 4` đã thiết kế ở [tài liệu Pha 1](./2026-12-08-ke-hoach-thuc-hien-bo-du-lieu-chot.md), mỗi làn giao cho 1 subagent trên các tệp không giao thoa, tuân thủ nghiêm bảng thứ tự tuần tự cho 10 tệp dùng chung và review sau từng Wave.
2. **Thực thi tuần tự theo thứ tự topo duy nhất (`executing-plans`):** `Task 1 → Task 20 → Task 8 → Task 2 → Task 3 (tích hợp) → Task 4 → Task 15 → Task 9 → Task 10 → Task 12 → Task 5 → Task 7 → Task 11 → Task 13 → Task 16 → Task 17 → Task 18 → Task 19`, sau đó mới đến 2 milestone tùy chọn `Task 6` (Nemo) và `Task 14` (Lindera WASM v0.5+).

Khuyến nghị bắt đầu bằng **Wave 1** (`Task 1`, `Task 3` trên fixture/thư mục tạm, `Task 8`, `Task 20`) song song vì 4 Task này hoàn toàn không đụng file nhau và mở khóa toàn bộ Wave 2.
