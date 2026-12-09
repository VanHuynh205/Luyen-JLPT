# Kế hoạch thực hiện Bộ dữ liệu & Tài nguyên học liệu đã chốt (Pha 1: BMAD + Tickets)

- **Ngày lập:** 2026-12-08
- **Nguồn chân lý:** [2026-12-08-quyet-dinh-chot-bo-du-lieu-va-tai-nguyen.md](./2026-12-08-quyet-dinh-chot-bo-du-lieu-va-tai-nguyen.md)
- **Tài liệu coding chi tiết đi kèm:** [2026-12-08-ke-hoach-coding-bo-du-lieu-chot.md](./2026-12-08-ke-hoach-coding-bo-du-lieu-chot.md)
- **Mục tiêu tổng thể:** Đưa toàn bộ quyết định chốt dữ liệu mở, sửa dứt điểm 6 lỗ hổng thực chứng trong mã nguồn hiện hành, thiết lập ranh giới pháp lý cứng giữa `public-open` và `personal-study`, và khóa cổng QA thực chứng trên gói build thật trước khi phát hành.

---

## 1. Nguyên tắc phân tách 2 cấu hình đóng gói (`public-open` vs `personal-study`)

Mọi script build, cổng CI, bản deploy web, bản Tauri Desktop/Mobile và GitHub Releases tuân thủ ranh giới cứng sau:

| Tiêu chí | `public-open` *(Mặc định CI, Web deploy, GitHub Releases)* | `personal-study` *(Chỉ bật cục bộ qua cờ tường minh)* |
| --- | --- | --- |
| **Cách kích hoạt** | Mặc định khi chạy `pnpm packs:build` và `pnpm packs:verify`. | Chỉ chạy cục bộ bằng `--profile personal-study` hoặc `PACK_PROFILE=personal-study` (bị chặn cứng nếu `CI=true` hoặc `GITHUB_ACTIONS=true`). |
| **Nội dung lõi** | Chỉ dùng bộ fixture tự soạn sạch bản quyền (`n4-open-sample`, `n3-open-sample` mang tiền tố ID riêng `open-n4-*`/`open-n3-*` để không trùng khóa tiến độ Supabase `(user_id, level, item_id)` của dữ liệu cá nhân) + học liệu mở (`TUFS`, `TALPCo`). Không đóng gói N4 Minna hay 9 đề N4 vào bản phát hành công khai. | Bổ sung N4 Minna đầy đủ (`1.182/118/388/148` + `403` compound), 9 đề N4 (`719` câu) và 4 sách N3 nội bộ (`infra/dataset_n3/`, `infra/content/n3/`). |
| **Gói mở rộng cho phép** | 10 gói mở đã chốt: `kanjivg-n4`, `kanjivg-n3`, `kanjivg-joyo`, `radicals-edrdg` (phần 1), `dict-javi-core`, `tokenizer-wasm` (`BSD-3-Clause`), `pitch-n4`, `pitch-n3`, `audio-n4-vocab` (Tầng 1), `audio-n3-vocab` (Tầng 1). *(Gỡ `audio-n3-choukai` khỏi kỳ vọng release đợt này cho tới khi biên soạn/thu âm nội dung 5 dạng ở milestone riêng.)* | Bổ sung `audio-n4-exams` (6 băng audio N4 nạp cục bộ, không gọi signed URL khi thiếu blob) và gói tùy chọn Tầng 2 `VOICEVOX Nemo` (sau khi qua duyệt mù 30–50 mẫu khó gắn SHA-256 clip). |
| **Ràng buộc xuyên suốt** | 0% AI cloud (`AD-18`), tách gói dữ liệu ngoài lõi `AGPL-3.0-only`, bảo toàn 21 route trong `App.tsx` (18 smoke + `/tu-doc`, `/tra-nhanh`, `/so-tay`), `/ngu-phap/$patternId` không có quiz, `/tien-do` giữ thông báo trống khi chưa có tiến độ, trần APK Android `60 MiB` (`native.yml:228`). | Cấm chạy trên workflow deploy công khai; cách ly cache Dexie bằng origin/port riêng + metadata `profile`; bảo toàn 100% ID N4 (`1.182 / 118 / 388 / 148`) trong suite cá nhân; dọn sạch tàn dư khi chuyển ngược về `public-open`. |

---

## 2. Bảng tổng hợp 6 Phân hệ & 20 Ticket (`TK-01` .. `TK-20`)

### 2.1. Tổng quan 6 Phân hệ (Workstreams)

| Phân hệ | Phạm vi chính | Dải Ticket |
| --- | --- | --- |
| **Phân hệ 1** | Profile `public-open` / `personal-study`, Cổng CI fail-fast & Hiệu đính N3 nội bộ | `TK-01` .. `TK-03` |
| **Phân hệ 2** | Audio Từ vựng 2 tầng, Pitch Accent OJAD `〜ます` `[n-1]` & Schema Choukai N3 | `TK-04` .. `TK-07` |
| **Phân hệ 3** | Từ điển Nhật–Việt 2 lớp (`dict-javi-core`), Sửa `dict-pack.ts`/`search.ts` & Duyệt tay Hán Việt | `TK-08` .. `TK-11` |
| **Phân hệ 4** | WASM Tokenizer thuần `BSD-3-Clause`, Vá SUW/Kanji lạ, Sửa nhãn JLPT & Lộ trình `lindera-wasm` | `TK-12` .. `TK-14` |
| **Phân hệ 5** | KanjiVG đa gói (N4/N3/Jōyō), Đồng bộ Bounding Box `strokeMatcher` & Gói rời RADKFILE Phần 1 | `TK-15` .. `TK-17` |
| **Phân hệ 6** | Ghi công (`NOTICE` / `AboutPage` / Tauri Allowlist), Cổng QA Gói thật & `.graphifyignore` | `TK-18` .. `TK-20` |

### 2.2. Danh sách đầy đủ 20 Ticket

| Ticket | Phân hệ | Tiêu đề ngắn | Profile | Ưu tiên | Blocked by | Wave | Đầu ra chính |
| --- | :---: | --- | --- | :---: | --- | :---: | --- |
| `TK-01` | 1 | Tách profile `public-open` vs `personal-study` trong `packs.ts` | Cả hai | P0 | Không | Wave 1 | `packs.ts`, `extensions.ts`, script `:personal` |
| `TK-02` | 1 | Cổng CI fail-fast biên giới `public-open` | `public-open` | P0 | `TK-01` | Wave 2 | `verify-public-open.ts`, `ci.yml`, `web-deploy.yml` |
| `TK-03` | 1 | Hiệu đính N3 nội bộ (31 `word_type`, giữ `p.90`, sửa `mock-07` Q1) | `personal-study` | P1 | Không | Wave 1 | `import-n3.ts`, `verify-n3.ts`, `doc_hieu.jsonl`, `n3` v1.0.1 |
| `TK-04` | 2 | Vá `build-audio-packs.ts`, `CREDITS-AUDIO.json`, `Flashcard` `audioPackId` | Cả hai | P0 | `TK-01` | Wave 2 | Tar ustar, `ffprobe`, `CREDITS-AUDIO.json`, `normalizePitchLookupKey` |
| `TK-05` | 2 | Pipeline Audio Tầng 1 (`Kanji alive` + `TUFS MP3` + tách Web Speech) | `public-open` | P1 | `TK-04` | Wave 3 | `vocab-audio-tier1.ts`, báo cáo độ phủ tách Web Speech |
| `TK-06` | 2 | Pipeline tùy chọn Tầng 2 `VOICEVOX Nemo` (`heiban [0]` & duyệt mù) | `personal-study` | P2 | `TK-05`, `TK-07` | Wave 4 | `voicevox-nemo.ts`, `nemo-spotcheck.ts` (30–50 mẫu khó) |
| `TK-07` | 2 | Pitch `word|reading`, OJAD `〜ます` `[n-1]`, UI `Dạng từ điển` & Choukai N3 | `public-open` | P0 | `TK-04` | Wave 3 | `build-pitch-pack.ts`, `PitchBadge.tsx`, `VocabularyPage.tsx`, `choukai-n3-schema.ts` |
| `TK-08` | 3 | Schema `DictPack` v2 (`sensesVi` + `sensesEn`, `TALPCo`) tương thích v1 | `public-open` | P0 | Không | Wave 1 | `core/dictionary/types.ts`, `core/dictionary/validate.ts` |
| `TK-09` | 3 | Cải tổ `dict-pack.ts`: chặn bridge, tiền lọc từng nghĩa, sửa `minnaOverlap=0` | `public-open` | P0 | `TK-08` | Wave 2 | `dict-pack.ts` + QA 3 phép đo độc lập |
| `TK-10` | 3 | Sửa ranking & p95 `search.ts` (`< 50 ms`) + UI nhãn nguồn 2 lớp | `public-open` | P0 | `TK-08` | Wave 2 | `search.ts`, `GlobalSearchDialog.tsx`, `WordLookupHost.tsx` |
| `TK-11` | 3 | Quy trình duyệt tay Hán Việt (`Unihan` × `KANJIDIC2`) & chặn ghép máy móc | `public-open` | P1 | `TK-08`, `TK-09`, `TK-10` | Wave 3 | `hanviet-candidates.ts`, sửa `deriveHanViet` |
| `TK-12` | 4 | Nạp CSV `UniDic CWJ 2.1.2` (`kana`), bổ trợ `NAIST-jdic`, sạch `BSD-3` | `public-open` | P0 | `TK-01` | Wave 2 | `tokenizer-unidic.ts`, `tokenizer-pack.ts` v2 (0 `IPADIC`, 0 `jlpt`) |
| `TK-13` | 4 | Vá `tokenizer.worker.ts` (Kanji lạ/từ ghép) & sửa nhãn JLPT `localReader.ts` | `public-open` | P0 | `TK-10`, `TK-12` | Wave 3 | `tokenizer.worker.ts`, `localReader.ts`, `LocalReaderPage.tsx` |
| `TK-14` | 4 | Mốc v0.5+: `lindera-wasm` (`MIT`) + từ điển rời + `compoundMerge.ts` | `public-open` | P2 | `TK-12`, `TK-13` | Wave 4 | `tokenizer-lindera.ts`, `compoundMerge.ts`, Worker WASM |
| `TK-15` | 5 | KanjiVG đa gói (N4/N3/Jōyō), fail-fast SVG & lọc Jōyō KANJIDIC2 `<grade>` | `public-open` | P0 | `TK-01`, `TK-04` | Wave 2 | `kanjivg-pack.ts` `r20260714`, `kanjivgSource.ts` |
| `TK-16` | 5 | Đồng bộ Bounding Box `kanjivg-pack.ts` ↔ `strokeMatcher.ts` & Test SVG thật | `public-open` | P0 | `TK-15` | Wave 3 | `coordSpace: "bbox-100"`, test 5 chữ SVG thật |
| `TK-17` | 5 | Gói rời `radicals-edrdg` (RADKFILE Phần 1) & UI *"Thành phần tra cứu"* | `public-open` | P1 | `TK-15` | Wave 3 | `radicals-pack.ts`, `radicalsSource.ts`, `RadicalLookupPanel.tsx` |
| `TK-18` | 6 | Đồng bộ `NOTICE`, `AboutPage.tsx`, Tauri allowlist Desktop+Mobile | `public-open` | P0 | `TK-01`, `TK-04`, `TK-09`, `TK-12`, `TK-15`, `TK-17` | Wave 4 | `NOTICE`, `AboutPage.tsx`, 2 `default.json`, contract tests |
| `TK-19` | 6 | Cổng QA thực chứng gói thật (catalog, p95, E2E Flashcard offline) | `public-open` *(nhánh Nemo tùy chọn)* | P0 | `TK-02`, `TK-05`, `TK-10`, `TK-13`, `TK-16`, `TK-18` | Wave 4 | `qa-real-packs.ts`, lắp ghép catalog theo profile, E2E `audio-choukai.spec.ts` |
| `TK-20` | 6 | Tạo `.graphifyignore` loại trừ `infra/content/` và `infra/packs/` | `public-open` | P1 | Không | Wave 1 | `.graphifyignore`, test kiểm chứng `graphify.detect` |

---

## 3. Sơ đồ phụ thuộc (Dependency Graph)

```mermaid
flowchart LR
  subgraph W1["Wave 1: Nen tang & Doc lap"]
    TK01["TK-01: Tach profile packs.ts"]
    TK03["TK-03: Hieu dinh N3 noi bo"]
    TK08["TK-08: Schema DictPack v2"]
    TK20["TK-20: Cau hinh .graphifyignore"]
  end

  subgraph W2["Wave 2: Pipeline loi & Cong CI"]
    TK02["TK-02: Cong CI public-open"]
    TK04["TK-04: Va audio pack & Flashcard"]
    TK09["TK-09: Cai to dict-pack.ts & QA"]
    TK10["TK-10: Sua search.ts & UI 2 lop"]
    TK12["TK-12: UniDic CSV & sach BSD-3"]
    TK15["TK-15: KanjiVG da goi & fail-fast"]
  end

  subgraph W3["Wave 3: Tich hop & Sua lech nghiep vu"]
    TK05["TK-05: Audio Tang 1 Kanji alive + TUFS"]
    TK07["TK-07: Pitch OJAD masu & Choukai N3"]
    TK11["TK-11: Duyet tay Han Viet"]
    TK13["TK-13: Worker Kanji la & localReader"]
    TK16["TK-16: Dong bo BBox strokeMatcher"]
    TK17["TK-17: Goi roi RADKFILE Phan 1"]
  end

  subgraph W4["Wave 4: Tang 2, v0.5+, Ghi cong & QA cuoi"]
    TK06["TK-06: VOICEVOX Nemo & duyet mu"]
    TK14["TK-14: v0.5+ lindera-wasm & merge"]
    TK18["TK-18: NOTICE, AboutPage & Tauri"]
    TK19["TK-19: Cong QA goi that & E2E offline"]
  end

  TK01 --> TK02
  TK01 --> TK04
  TK01 --> TK12
  TK01 --> TK15
  TK04 --> TK15

  TK08 --> TK09
  TK08 --> TK10

  TK04 --> TK05
  TK04 --> TK07
  TK08 --> TK11
  TK09 --> TK11
  TK10 --> TK11
  TK10 --> TK13
  TK12 --> TK13
  TK15 --> TK16
  TK15 --> TK17

  TK05 --> TK06
  TK07 --> TK06
  TK12 --> TK14
  TK13 --> TK14

  TK01 --> TK18
  TK04 --> TK18
  TK09 --> TK18
  TK12 --> TK18
  TK15 --> TK18
  TK17 --> TK18

  TK02 --> TK19
  TK05 --> TK19
  TK10 --> TK19
  TK13 --> TK19
  TK16 --> TK19
  TK18 --> TK19
```

---

## 4. Lộ trình thực thi theo 4 Đợt (Wave 1 → Wave 4) & Cảnh báo tệp giao thoa

### 4.1. Chiến lược chạy song song theo Đợt

- **Đợt 1 (Wave 1 — 4 làn song song hoàn toàn độc lập):**
  - Làn A: `TK-01` (`infra/scripts/src/packs.ts`, `extensions.ts`, fixture tự soạn `n4-open-sample`/`n3-open-sample`, cách ly cache Dexie `packSource.ts`, tách suite công khai vs cá nhân gồm cả `tests/mobile/ios/vocabulary.yaml`)
  - Làn B: `TK-03` (chỉ chạy importer/validator trên fixture hoặc thư mục tạm độc lập: `import-n3.ts`, `verify-n3.ts`, `frontend/src/core/content/{types,validate}.ts`, `infra/dataset_n3/jsonl/doc_hieu.jsonl`; không ghi `infra/packs/` hay gọi gate của `TK-02` trong Wave 1)
  - Làn C: `TK-08` (`frontend/src/core/dictionary/{types,validate}.ts` + cập nhật đọc nghĩa tối thiểu ở `dict-pack.ts:179` & `search.ts:172` để `pnpm typecheck` xanh độc lập)
  - Làn D: `TK-20` (`.graphifyignore`, test sạch trên checkout `tests/repo/graphify-ignore.test.mjs`)
- **Đợt 2 (Wave 2 — 5 làn song song, riêng `TK-15` nối sau `TK-04`):**
  - Làn A: `TK-02` (`verify-public-open.ts` quét toàn bộ `frontend/dist/` + nội dung TAR/`CREDITS-AUDIO.json`, `.gitignore`, `ci.yml`, `web-deploy.yml`, `native.yml`)
  - Làn B: `TK-04` → `TK-15` (chạy tuần tự để tránh đụng `frontend/src/core/extensions/types.ts`; `TK-04` sửa luôn checksum/duplicate guard ở `extensionTransport.ts` và chặn fallback signed URL cho `audio-n4-exams`)
  - Làn C: `TK-09` (`infra/scripts/src/dict-pack.ts` + chạy được từ checkout công khai không có N4 Minna)
  - Làn D: `TK-10` (`frontend/src/core/dictionary/search.ts`, `GlobalSearchDialog.tsx`, `WordLookupHost.tsx`, `QuickLookupPage.tsx`)
  - Làn E: `TK-12` (`infra/scripts/src/tokenizer-unidic.ts`, `tokenizer-pack.ts`)
- **Đợt 3 (Wave 3 — 6 làn song song; chỉ `TK-05` ghi `infra/scripts/package.json`, `TK-17` nối script sau `TK-05` hoặc gom ở bước tích hợp):**
  - Làn A: `TK-05` (`vocab-audio-tier1.ts`, `build-audio-packs.ts`, `infra/scripts/package.json`)
  - Làn B: `TK-07` (`build-pitch-pack.ts`, `PitchBadge.tsx`, `Flashcard.tsx`, `VocabularyPage.tsx`, `choukai-n3-schema.ts`)
  - Làn C: `TK-11` (`hanviet-candidates.ts`, cập nhật rule Hán Việt trong `dict-pack.ts` & `WordLookupHost.tsx`)
  - Làn D: `TK-13` (`tokenizer.worker.ts`, `localReader.ts`, `LocalReaderPage.tsx`)
  - Làn E: `TK-16` (`kanjivgTypes.ts`, `strokeMatcher.ts`, `kanjivg-pack.ts`, `kanjivgSource.ts`)
  - Làn F: `TK-17` (`radicals-pack.ts`, `radicalsTypes.ts`, `radicalsValidate.ts`, `radicalsSource.ts`, `RadicalLookupPanel.tsx`, `KanjiLibraryPage.tsx`, thêm `"radicals-edrdg"` vào `core/extensions/types.ts`)
- **Đợt 4 (Wave 4 — Ghi công, Cổng QA chốt phát hành `public-open`, và 2 Milestone tùy chọn tách riêng):**
  - Bắt buộc cho release `public-open`: `TK-18` (`NOTICE`, `AboutPage.tsx`, 2 tệp Tauri `default.json`, contract tests) → `TK-19` (tập hợp catalog theo profile + CSP, `qa-real-packs.ts`, E2E `audio-choukai.spec.ts`).
  - Milestone tùy chọn tách riêng (không chặn release `public-open`): `TK-06` (`voicevox-nemo.ts`, `nemo-spotcheck.ts` — nối sau `TK-05` và `TK-07`) và `TK-14` (`tokenizer-lindera.ts`, `compoundMerge.ts`, mở nhánh WASM v0.5+ trong `tokenizer.worker.ts`).

*Thứ tự topo duy nhất khi chạy tuần tự (không `/swarm`):* `TK-01 → TK-20 → TK-08 → TK-02 → TK-03 (tích hợp) → TK-04 → TK-15 → TK-09 → TK-10 → TK-12 → TK-05 → TK-07 → TK-11 → TK-13 → TK-16 → TK-17 → TK-18 → TK-19` (sau đó mới đến milestone tùy chọn `TK-06`, `TK-14`).

### 4.2. Danh sách tệp giao thoa bắt buộc chạy tuần tự

| Tệp giao thoa | Các Ticket chạm vào | Thứ tự bắt buộc |
| --- | --- | --- |
| `frontend/src/core/extensions/types.ts` | `TK-04`, `TK-15`, `TK-17` | `TK-04` → `TK-15` → `TK-17` |
| `infra/scripts/package.json` & `package.json` | `TK-01`, `TK-02`, `TK-05`, `TK-17`, `TK-19` | `TK-01` → `TK-02` → `TK-05` → `TK-17` → `TK-19` (không sửa song song trong Wave 3) |
| `infra/scripts/src/build-audio-packs.ts` | `TK-04`, `TK-05` | `TK-04` → `TK-05` |
| `frontend/src/components/vocabulary/Flashcard.tsx` & `VocabularyPage.tsx` | `TK-04`, `TK-07` | `TK-04` → `TK-07` |
| `infra/scripts/src/dict-pack.ts` | `TK-08`, `TK-09`, `TK-11` | `TK-08` (đọc nghĩa tối thiểu) → `TK-09` → `TK-11` |
| `frontend/src/core/dictionary/search.ts` | `TK-08`, `TK-10` | `TK-08` (đọc nghĩa tối thiểu) → `TK-10` |
| `frontend/src/components/lookup/WordLookupHost.tsx` | `TK-10`, `TK-11` | `TK-10` → `TK-11` |
| `infra/scripts/src/kanjivg-pack.ts` | `TK-15`, `TK-16` | `TK-15` → `TK-16` |
| `frontend/src/adapters/worker-bridge/tokenizer.worker.ts` | `TK-13`, `TK-14` | `TK-13` → `TK-14` |
| `infra/scripts/src/verify-public-open.ts` | `TK-02`, `TK-19` | `TK-02` → `TK-19` |

---

## 5. Chi tiết từng Ticket (`TK-01` .. `TK-20`)

### Phân hệ 1: Profile `public-open` / `personal-study`, Cổng CI & Hiệu đính N3 nội bộ

#### `TK-01` — Tách profile đóng gói `public-open` vs `personal-study` trong `packs.ts`
- **Profile:** Cả hai (`public-open` mặc định, `personal-study` opt-in cục bộ)
- **Ưu tiên:** P0 | **Wave:** 1 | **Blocked by:** Không
- **Phạm vi:**
  - Thêm kiểu `PackProfile = "public-open" | "personal-study"` và hàm `resolvePackProfile` đọc từ CLI `--profile` hoặc biến môi trường `PACK_PROFILE` (mặc định `"public-open"`).
  - Chặn cứng `personal-study` khi `CI=true`, `CI=1` hoặc `GITHUB_ACTIONS=true`.
  - Ở `public-open`: chỉ đóng gói bộ fixture tự soạn sạch bản quyền (`n4-open-sample`, `n3-open-sample` mang tiền tố ID riêng `open-n4-*` / `open-n3-*` để không trùng khóa tiến độ Supabase `(user_id, level, item_id)` của dữ liệu cá nhân); bỏ qua `infra/content/n4/`, `infra/dataset_n4_exams/` và `infra/content/n3/` khi build công khai; dọn sạch tàn dư bản cá nhân trong `infra/packs/` và `frontend/public/packs/`.
  - Ở `personal-study`: giữ đầy đủ N4 Minna (`1.182/118/388/148` + `403` compound), 9 đề N4 và 4 sách N3 nội bộ; chạy `verifyN4AgainstDataset` và các bài kiểm tra đọc trực tiếp dữ liệu N4/N3 thật.
  - Cách ly cache Dexie giữa 2 profile (`frontend/src/adapters/content-pack/packSource.ts:79-101`): lưu `profile` vào metadata cache `packs` (hoặc dùng origin/port riêng khi dev) để khi chuyển từ `personal-study` (`n3 1.0.1`) về `public-open` (`n3-open-sample 1.0.0`), cache cá nhân không đè bản công khai mà vẫn giữ nguyên progress/SRS của tài khoản.
  - Khai báo `PUBLIC_OPEN_EXTENSION_IDS` (10 gói mở: `kanjivg-n4`, `kanjivg-n3`, `kanjivg-joyo`, `radicals-edrdg`, `dict-javi-core`, `tokenizer-wasm`, `pitch-n4`, `pitch-n3`, `audio-n4-vocab`, `audio-n3-vocab`) và `PUBLIC_OPEN_LICENSES` trong `infra/scripts/src/extensions.ts`.
  - Cập nhật đường kiểm thử công khai (`tests/web/level-switcher.spec.ts`, `tests/mobile/ios/vocabulary.yaml` đang assert `見ます` / `1 / 1182`, các Vitest đọc thẳng `infra/content/n4/`) tách rõ suite `public-open` (trên fixture tự soạn) và suite `personal-study` (đủ `1.182` từ).
  - Thêm npm script `packs:build:personal` và `packs:verify:personal` trong `package.json` và `infra/scripts/package.json`.
- **Acceptance Criteria:**
  - [ ] Build `public-open` chạy thành công từ checkout công khai sạch (không có `infra/content/n4/`, `infra/dataset_n4_minnanihongo/`, `infra/dataset_n4_exams/`, `infra/content/n3/`) và chỉ xuất fixture tự soạn mang tiền tố `open-n4-*` / `open-n3-*`.
  - [ ] Học một thẻ fixture (`open-n4-*`) không đổi trạng thái tiến độ Supabase `(user_id, level, item_id)` của thẻ cá nhân; chuyển qua lại giữa 2 profile trên cùng origin không làm lộ cache cá nhân.
  - [ ] `packs:build:personal` cục bộ đóng gói và xác minh đủ N4 Minna (`1.182/118/388/148`), 9 đề N4 và N3 thật cùng kiểm tra xung đột ID N3 vs N4.
  - [ ] `CI=true` + `PACK_PROFILE=personal-study` thoát mã lỗi khác 0.
  - [ ] `verifyPacks` ở `public-open` fail-fast khi thấy `audio-n4-exams`, gói `nemo`, `access === "private-signed"`, hoặc ID/license ngoài 10 gói allowlist.
- **Rủi ro & Kiểm soát:** Hiện `git ls-files` vẫn đang theo dõi 10 tệp `infra/content/n4/`, 27 tệp `infra/dataset_n4_minnanihongo/` và 11 tệp `infra/dataset_n4_exams/`; cần tách lưu dữ liệu cá nhân ngoài nhánh xuất bản công khai trước lần push/release công khai đầu tiên (xem `TK-02`). Giữ `local-note.txt` khi dọn thư mục mẫu để không vỡ `packs.test.ts`.
- **Cổng nghiệm thu:** `pnpm --filter @luyen/infra-scripts test`, `pnpm packs:build`, `pnpm packs:verify`, `pnpm typecheck`, `pnpm check`, suite E2E công khai và `packs:verify:personal` cục bộ đều xanh.

#### `TK-02` — Cổng CI fail-fast kiểm soát biên giới `public-open` cho workspace, `frontend/dist` & toàn bộ workflow phát hành
- **Profile:** `public-open` | **Ưu tiên:** P0 | **Wave:** 2 | **Blocked by:** `TK-01`
- **Phạm vi:**
  - Thêm `infra/dataset_n3/`, `infra/content/n3/`, và thư mục staging cá nhân (`infra/extensions-dist/personal/`) vào `.gitignore` để không bao giờ vô tình commit vào nhánh công khai; quy định rõ quy trình kiểm ref/lịch sử Git trước lần chia sẻ công khai đầu tiên đối với các tệp N4 Minna/9 đề N4 đang được Git theo dõi.
  - Tạo `infra/scripts/src/verify-public-open.ts` (CLI `pnpm packs:gate:public-open`) làm cổng kiểm toán fail-closed duy nhất gồm 3 lớp:
    1. **Lớp Workspace (`git ls-files`, mặc định strict trên đường công khai):** chặn `infra/de_jlptn4/`, `infra/de_jlptn4_2/`, `infra/dataset_n3/`, `infra/content/n3/`, tệp `*.pdf`, audio thô 6 băng N4, artifact `*nemo*` (và cảnh báo/chặn cứng các tệp N4 Minna / 9 đề N4 trên nhánh/ref phát hành công khai).
    2. **Lớp Toàn bộ thư mục staging phát hành (`frontend/public/`, `infra/packs/`, `frontend/dist/`):** duyệt đệ quy **toàn bộ `frontend/dist/`** (không chỉ `/packs`) sau lần build cuối theo allowlist `public-open`, parse `index.json` và `extensions-index.json`, chặn mọi tệp lạ lọt vào `frontend/public/` hoặc `frontend/dist/`.
    3. **Lớp Kiểm nội dung TAR ngay từ Wave 2:** với mọi tệp `.tar` trong cây xuất bản `public-open`, giải nén và đối chiếu 1-1 `tập .opus trong TAR = manifest = CREDITS-AUDIO.json`, kiểm checksum header ustar, cấm trùng tên sau chuẩn hóa, kiểm hash clip, cặp nguồn–license và chặn cứng `voicevox-nemo` / `personal-exam-source`.
  - Gắn cổng vào **cả 3 workflow**: `.github/workflows/ci.yml`, `.github/workflows/web-deploy.yml` (trước `wrangler deploy`), và `.github/workflows/native.yml` (sau bước build frontend của Windows/Android/iOS và trước `gh release create`, đồng thời giữ gói mở rộng tùy chọn ngoài APK để tôn trọng trần `60 MiB` tại `native.yml:228`).
- **Acceptance Criteria:**
  - [ ] Tệp lạ đặt ngoài `/packs` trong `frontend/public/` hoặc `frontend/dist/`, tệp `n3/1.0.0/vocabulary.json` thật, `audio-n4-exams`, hoặc `.tar` thiếu `CREDITS-AUDIO.json` / có clip dư không nằm trong credits đều khiến `pnpm packs:gate:public-open` thoát mã 1.
  - [ ] `extensions-index.json` chứa `private-signed`, `audio-n4-exams`, hoặc license chứa `NC`/`ND`/`VOICEVOX Nemo` khiến gate fail-fast.
  - [ ] `ci.yml`, `web-deploy.yml` và `native.yml` đều chạy gate trên toàn bộ `frontend/dist/` sau lần build cuối.
- **Rủi ro & Kiểm soát:** Chạy gate sau `pnpm --filter @luyen/frontend build` (vốn gọi lại `pnpm packs` tại `frontend/package.json:9`) để đảm bảo kiểm chính xác các byte sẽ xuất lên Cloudflare/Releases.
- **Cổng nghiệm thu:** `pnpm --filter @luyen/infra-scripts test -- src/verify-public-open.test.ts` và `pnpm packs:gate:public-open` xanh.

#### `TK-03` — Hiệu đính dữ liệu N3 nội bộ: 31 biến thể `word_type`, bảo toàn `p.90`, sửa `mock-07` Q1
- **Profile:** `personal-study` | **Ưu tiên:** P1 | **Wave:** 1 *(chạy độc lập trên fixture/thư mục tạm; kiểm tích hợp profile sau `TK-02`)* | **Blocked by:** Không
- **Phạm vi:**
  - Viết `normalizeN3WordType(raw)` trong `infra/scripts/src/import-n3.ts` chuẩn hóa đủ 31 biến thể `word_type` trong `infra/dataset_n3/jsonl/tu_vung.jsonl` về 10 nhãn chữ thường chuẩn (`danh từ`, `động từ する`, `tự động từ`, `tha động từ`, `động từ`, `tính từ い`, `tính từ な`, `phó từ`, `liên từ`, `liên thể từ`), bảo toàn `wordTypeRaw` và `wordTypeTags`, fail-fast nếu gặp nhãn lạ.
  - Thêm 2 trường tùy chọn `wordTypeRaw?: string` và `wordTypeTags?: string[]` vào `VocabWord` (`frontend/src/core/content/types.ts:28-39`) và `validate.ts:68-74`.
  - Sửa `infra/dataset_n3/jsonl/doc_hieu.jsonl:37` (`mock-07` Q1) thành `"①「それ」は何を指すか。"` (giữ nguyên `answerIndex: 3`).
  - Bảo toàn 330 kanji N3 và khoảng trống `p.90` (`n3-kanji-k274` → `n3-kanji-k281`, không có `k275..k280`). Tái sinh `infra/content/n3/*.json` cục bộ (nằm trong `.gitignore`, không commit vào nhánh công khai) và nâng `VERSION` từ `1.0.0` lên `1.0.1`.
- **Acceptance Criteria:**
  - [ ] 880/880 dòng từ vựng N3 ánh xạ thành công qua bảng 31 biến thể; nhãn lạ ném lỗi kèm `file:line`.
  - [ ] Mục đa chức năng giữ đầy đủ mảng `wordTypeTags` đã sắp xếp và nguyên văn `wordTypeRaw`.
  - [ ] `mock-07` Q1 khớp `"①「それ」は何を指すか。"` và `answerIndex === 3`.
  - [ ] `kanji.json` giữ đúng 330 mục, 0 ID bị xóa, giữ nguyên khoảng trống `k274 → k281`.
- **Rủi ro & Kiểm soát:** Trong Wave 1, chỉ chạy unit test trên fixture/thư mục tạm (không ghi đè `infra/packs/` và không gọi `packs:gate:public-open` của `TK-02`). Sau khi `TK-02` xong, chạy kiểm tích hợp `packs:verify:personal` rồi quay lại `pnpm packs:build` (`public-open`).
- **Cổng nghiệm thu:** `verify-n3.test.ts`, `pnpm typecheck`, `pnpm test` xanh (bước tích hợp `packs:verify:personal` + `packs:gate:public-open` chạy sau `TK-02`).

---

### Phân hệ 2: Audio Từ vựng 2 tầng, Pitch Accent OJAD `〜ます` & Lộ trình Choukai N3

#### `TK-04` — Vá `build-audio-packs.ts`, `CREDITS-AUDIO.json`, helper `normalizePitchLookupKey` & bỏ hardcode `audio-n4-vocab`
- **Profile:** Cả hai (`audio-n4-exams` chỉ cho phép dưới `personal-study`) | **Ưu tiên:** P0 | **Wave:** 2 | **Blocked by:** `TK-01`
- **Phạm vi:**
  - Sửa `createTarArchive` (`infra/scripts/src/build-audio-packs.ts:51-85`) và `unpackTarEntries` (`frontend/src/adapters/extensions/extensionTransport.ts:190-241`): đo độ dài bằng `Buffer.byteLength(..., "utf8")`; giữ trần đường dẫn ứng dụng `200` ký tự khớp `ENTRY_PATH` (`validate.ts:14`), tách `prefix` (`<= 155` byte, offset `345`) + `name` (`<= 100` byte, offset `0`) cho đường dẫn `101..200` byte; reader kiểm checksum header ustar và từ chối tên trùng sau chuẩn hóa (cấm ghi đè im lặng trong `Map`).
  - Đo `durationSec` thật bằng `ffprobe` (`probeDurationSec`); thay `continue` im lặng khi thiếu thư mục nguồn (`hasSourceAudio: true`) bằng fail-fast; chặn build `audio-n4-exams` nếu `profile !== "personal-study"`.
  - Với đường phát `audio-n4-exams` (`ChoukaiPlayer.tsx:144`, `webAudioAdapter.ts:340`, `sign-audio-pack.ts:9`): khi thiếu blob cục bộ, hiển thị trạng thái *"Chưa cài gói audio cục bộ"* thay vì gọi signed URL lên backend trên bản công khai; định nghĩa đường nạp `.tar` cá nhân từ file hoặc catalog loopback cục bộ.
  - Định nghĩa schema chuẩn `AudioClipCredit` (kèm `sha256` clip), `CreditsAudioFile`, `validateCreditsAudio` và đóng gói `CREDITS-AUDIO.json` khớp 1-1 với mọi `.opus` trong `.tar`.
  - Thêm helper thuần `normalizePitchLookupKey(word, reading)` vào `frontend/src/core/audio/pitch.ts`.
  - Bổ sung `"audio-n3-vocab"`, `"pitch-n4"`, `"pitch-n3"` vào `EXTENSION_PACK_IDS` (`frontend/src/core/extensions/types.ts:3-10`); thêm prop `audioPackId?: ExtensionPackId` vào `Flashcard.tsx:34-50,221-227` và truyền động theo `manifest.level` từ `VocabularyPage.tsx:708-719`, giữ chuẩn `entryKey="${word.id}.opus"`.
- **Acceptance Criteria:**
  - [ ] Đường dẫn tar `101..200` byte round-trip chính xác qua `unpackTarEntries`; vượt `200` ký tự, trùng tên sau chuẩn hóa, hoặc sai checksum header đều ném lỗi.
  - [ ] `durationSec` lấy từ `ffprobe` (> 0, làm tròn 2 chữ số); thiếu thư mục nguồn hoặc chạy `audio-n4-exams` ở `public-open` fail-fast.
  - [ ] Mọi `.tar` chứa `manifest.json` và `CREDITS-AUDIO.json` hợp lệ qua `validateCreditsAudio`, khớp 1-1 tập `.opus` trong TAR = manifest = credits.
  - [ ] `ChoukaiPlayer` không gọi signed URL khi thiếu blob `audio-n4-exams` trên bản công khai; `Flashcard` ở N4 dùng `audio-n4-vocab`, ở N3 dùng `audio-n3-vocab`, cùng `entryKey="${word.id}.opus"`.
- **Rủi ro & Kiểm soát:** Tính checksum tar octal 8-byte sau khi đã ghi xong `prefix` ở offset `345`; giữ nguyên `data-ocid="flashcard.speak_button"`.
- **Cổng nghiệm thu:** `build-audio-packs.test.ts`, `Flashcard.test.tsx`, `pnpm typecheck`, `pnpm check` xanh.

#### `TK-05` — Pipeline Audio Từ vựng Tầng 1 (`Kanji alive` + `TUFS MP3` + tách báo cáo Web Speech cục bộ)
- **Profile:** `public-open` | **Ưu tiên:** P1 | **Wave:** 3 | **Blocked by:** `TK-04`
- **Phạm vi:**
  - Tạo `infra/scripts/src/vocab-audio-tier1.ts` sử dụng `normalizePitchLookupKey(word, reading)` (`NFKC`, bỏ ký hiệu giáo trình `～`, `(に)`, `［を］`, quy Hiragana nhưng giữ nguyên Katakana cho từ ngoại lai).
  - Khớp chặt **cả mặt chữ và cách đọc** (duyệt riêng bộ ghi âm ví dụ của `Kanji alive`, đối chiếu cột ngôn ngữ `ja`/cách đọc/dạng từ trên `TUFS MP3`, loại câu dài và loại mọi bản ghi `NC`/`ND`). Thứ tự ưu tiên: `Kanji alive` → `TUFS MP3`.
  - Đóng gói `audio-n4-vocab` và `audio-n3-vocab` (Tầng 1) với entry `<word.id>.opus` (Opus 28 kbps mono `voip`), kích thước `<= 104_857_600` bytes, kèm `manifest.json` và `CREDITS-AUDIO.json` (`CC-BY-4.0`).
  - Xuất báo cáo độ phủ tách bạch số clip đóng gói Tầng 1 và ghi chú riêng `Web Speech cục bộ (localService === true)` không cộng vào tỷ lệ phủ clip.
- **Acceptance Criteria:**
  - [ ] Clip chỉ khớp mặt chữ mà khác cách đọc (`開く|あく` vs `開く|ひらく`), câu dài, hoặc nguồn có cờ `NC`/`ND` bị từ chối và ghi log.
  - [ ] Mọi entry tar có dạng `<word.id>.opus` qua `isSafeEntryPath`, kích thước gói `<= 104_857_600` bytes.
  - [ ] `packagedCoverageRate` chỉ tính từ `kanjiAliveCount + tufsCount`, không cộng Web Speech cục bộ.
  - [ ] `webAudioAdapter.ts` vẫn khóa cứng `localService === true` (0% TTS đám mây).
- **Rủi ro & Kiểm soát:** Kiểm chặt `isSafeEntryPath` cho mọi entry; không dùng dữ liệu N3 nội bộ trong profile `public-open`.
- **Cổng nghiệm thu:** `vocab-audio-tier1.test.ts`, `webAudioAdapter.test.ts`, `pnpm typecheck` xanh.

#### `TK-06` — Pipeline tùy chọn Tầng 2 `VOICEVOX Nemo` (ngoài `public-open`, sửa `heiban [0]` & duyệt mù 30–50 mẫu)
- **Profile:** `personal-study` (ngoài `public-open`) | **Ưu tiên:** P2 | **Wave:** 4 | **Blocked by:** `TK-05`, `TK-07`
- **Phạm vi:**
  - Tạo `infra/scripts/src/voicevox-nemo.ts`: chỉ chấp nhận endpoint loopback (`127.0.0.1` / `localhost`, chặn redirect ra ngoài loopback bằng `redirect: "error"`), yêu cầu tường minh `--profile=personal-study --enable-nemo --accept-nemo-terms`. Không nhúng engine/model vào Tauri.
  - Áp quy tắc `heiban [0]`: giữ `[0]` trong dữ liệu học (`pitch-*.json`), khi gọi API Nemo đặt `AccentPhrase.accent = moraCount` rồi gọi lại `POST /mora_pitch` và bắt buộc dùng chính mảng `AccentPhrase` trả về cho `POST /synthesis`. Bổ sung kiểm tra phân biệt *heiban* vs *odaka* bằng cụm có trợ từ `が`.
  - Tạo công cụ duyệt mù chuẩn duy nhất `infra/scripts/src/nemo-spotcheck.ts` chọn 30–50 mẫu khó duy nhất thuộc đủ 5 nhóm (`long-vowel`, `sokuon`, `masu-form`, `homograph`, `heiban-vs-odaka`), gắn nhãn `"Mẫu spot-check"`, khóa `sha256` clip + cấu hình giọng/speaker + `reviewer` + `reviewedAt` + ngưỡng duyệt; chặn đóng gói Tầng 2 nếu thiếu phiếu duyệt hoặc hash clip không khớp.
  - Ghi điều khoản đầy đủ (`機械学習での利用`, quyền dừng công bố, URL `https://voicevox.hiroshiba.jp/nemo/term/`) trong `CREDITS-AUDIO.json` và `NOTICE-VOICEVOX-NEMO.txt`.
- **Acceptance Criteria:**
  - [ ] Từ chối chạy nếu endpoint không phải loopback, có redirect ra ngoài loopback, `profile === "public-open"`, hoặc thiếu `--accept-nemo-terms`.
  - [ ] Unit test xác minh chuyển `heiban [0]` → `accent = moraCount`, gọi `/mora_pitch` và đưa chính mảng `AccentPhrase` trả về vào `/synthesis`, trong khi giữ nguyên `0` ở dữ liệu học.
  - [ ] Kiểm tra phân biệt *heiban* vs *odaka* với trợ từ `が` phát hiện sai khác đường cao độ F0.
  - [ ] `nemo-spotcheck.ts` tạo đủ 30–50 mẫu duy nhất phủ 5 nhóm khó, fail-fast khi thiếu phiếu duyệt, tái sinh clip lệch `sha256`, hoặc tỷ lệ đạt dưới ngưỡng.
- **Rủi ro & Kiểm soát:** Chỉ tồn tại trong `infra/scripts/src/`; tuyệt đối không import vào `frontend/` hay `desktop/`/`mobile/`.
- **Cổng nghiệm thu:** `voicevox-nemo.test.ts`, `nemo-spotcheck.test.ts`, `pnpm typecheck` xanh.

#### `TK-07` — Pitch Accent theo `word|reading`, quy tắc OJAD `〜ます` `[n-1]`, UI `Dạng từ điển` & Schema Choukai N3
- **Profile:** `public-open` | **Ưu tiên:** P0 | **Wave:** 3 | **Blocked by:** `TK-04`
- **Phạm vi:**
  - Nâng cấp `infra/scripts/src/build-pitch-pack.ts` hỗ trợ `--level=n4|n3` và nguồn danh mục từ vựng tùy biến (chạy được trên checkout công khai không có N4 Minna), hợp nhất `Kanjium accents.txt → UniDic aType → Wiktionary Pitch (lọc cứng Tokyo)` theo khóa `normalizePitchLookupKey(word, reading)`.
  - Cài đặt `deriveMasuPitch(word, reading, meta)`: **không** dựa vào heuristic `endsWith("ます") && isVerb` (vì 332/332 từ `〜ます` N4 không có `wordType`, còn N3 có 3 phản ví dụ nguyên thể tận cùng `ます` là `冷ます`, `だます`, `覚ます`); chỉ áp `downstep = splitMorae(reading).length - 1` khi xác minh đúng là động từ + trợ động từ lịch sự khẳng định `〜ます`, trường hợp chưa phân giải được thì dùng pitch exact có nguồn hoặc để trống.
  - Phân biệt `matchType: "exact" | "dictionary-form"` (kèm `dictWord`, `dictReading`), dùng chung bộ đọc tương thích cả mảng `number[]` cũ lẫn `PitchEntry` mới (gồm `dict-pack.ts:242-253`); sửa `computePitchContour` kiểm chặt `0 <= downstep <= moraCount` (trả rỗng thay vì âm thầm ép thành `0` = heiban).
  - Sửa `VocabularyPage.tsx:108-145,349-352`, `WordLookupHost.tsx:128-136` và `localReader.ts:92`: nạp gói `pitch-${manifest.level}`, xóa hoàn toàn map `byWord`, ưu tiên khớp cặp `(word, reading)` trên cả Flashcard, Lookup và Reader.
  - Sửa `PitchBadge.tsx` & `Flashcard.tsx`: hiển thị rõ `Dạng từ điển · <dictWord> [<n>]` khi `matchType === "dictionary-form"` và vẽ contour trên `dictReading`.
  - Tạo `infra/scripts/src/choukai-n3-schema.ts` đặc tả và validate 5 Mondai Choukai N3 mô phỏng (bắt buộc `illustrationPath` + `altVi` ở Mondai 4, 3 lựa chọn ở Mondai 5, nhãn `"Bài luyện mô phỏng N3"`, cấm URL audio từ `jlpt.jp`). *(Đợt này chỉ giao schema + validator + fixture; nội dung biên soạn & bản thu 5 dạng hoãn sang milestone nội dung riêng.)*
- **Acceptance Criteria:**
  - [ ] `deriveMasuPitch` trả `[3]` cho `たべます`, `[6]` cho `べんきょうします`, xử lý đúng `見ます` (không có `wordType`), và trả `null` cho `冷ます`, `だます`, `覚ます`, `増す`, `食べません`, `夢を見ます`.
  - [ ] `parseWiktionaryTokyoPitch` loại bỏ mục Kansai/Osaka/không rõ vùng; `computePitchContour` không biến downstep ngoài miền thành `0`.
  - [ ] Gói pitch mới đi qua `dict-pack.ts`, `VocabularyPage.tsx`, `WordLookupHost.tsx` và `localReader.ts` đều phân biệt đúng 2 cách đọc của `開く` (`あく` vs `ひらく`), `PitchBadge` hiển thị `Dạng từ điển · 見る [1]`.
  - [ ] Validator Choukai N3 kiểm đủ 5 Mondai, ảnh Mondai 4, nhãn mô phỏng và chặn audio `jlpt.jp`.
- **Rủi ro & Kiểm soát:** Luôn dùng `splitMorae` (không dùng `string.length`) để không đếm sai âm ghép `ゃゅょ`.
- **Cổng nghiệm thu:** `build-pitch-pack.test.ts`, `choukai-n3-schema.test.ts`, `pitch.test.ts`, `pnpm --filter @luyen/frontend test`, `pnpm typecheck` xanh.

---

### Phân hệ 3: Từ điển Nhật–Việt 2 lớp (`dict-javi-core`), `search.ts` & Duyệt tay Hán Việt

#### `TK-08` — Nâng schema `DictPack` v2 hỗ trợ từ điển 2 lớp & câu ví dụ `TALPCo`
- **Profile:** `public-open` | **Ưu tiên:** P0 | **Wave:** 1 | **Blocked by:** Không
- **Phạm vi:**
  - Mở rộng `frontend/src/core/dictionary/types.ts`: phân biệt kiểu dữ liệu v1/v2 trên đĩa với kiểu chuẩn hóa cho ứng dụng (`schemaVersion: 1 | 2`, `sensesVi?: DictSense[]`, `sensesEn?: DictSense[]`, `examples?: DictExample[]`, `DictSenseAttribution` bắt buộc cho v2 `wiktionary-vi`, gắn trạng thái `legacy-v1` cho gói v1 cũ mà không bịa revision/nguồn còn thiếu, `DictPackQaSummary` với 3 khối chỉ số QA độc lập).
  - Cập nhật `frontend/src/core/dictionary/validate.ts` xác thực chặt v2 và chuẩn hóa tương thích ngược gói v1 trong Dexie v4; đồng thời cập nhật phần đọc nghĩa tối thiểu ở `infra/scripts/src/dict-pack.ts:179` và `frontend/src/core/dictionary/search.ts:172` ngay trong `TK-08` để `pnpm typecheck` xanh độc lập ở Wave 1.
- **Acceptance Criteria:**
  - [ ] `validateDictPack` chấp nhận mục chỉ có `sensesEn`, chỉ có `sensesVi`, hoặc cả hai; từ chối mục rỗng cả hai lớp; gói v1 cũ đọc lên với trạng thái `legacy-v1` không bịa revision.
  - [ ] Từ chối v2 `wiktionary-vi` thiếu `attribution.url`, `revision` hoặc `shareAlike !== true`.
  - [ ] `pnpm typecheck` xanh độc lập ngay tại `TK-08`; kiểm tra mục v1 tiếng Việt và mục v2 chỉ có tiếng Anh đều chạy qua `search.ts` không lỗi.
- **Rủi ro & Kiểm soát:** Không dùng ép kiểu mù `as unknown as DictPack`; trả object đã chuẩn hóa để tránh prototype pollution.
- **Cổng nghiệm thu:** `frontend/src/core/dictionary/validate.test.ts`, `pnpm typecheck`, `pnpm --filter @luyen/frontend check` xanh.

#### `TK-09` — Cải tổ `dict-pack.ts`: chặn cầu nối tự động, tiền lọc từng nghĩa, sửa `minnaOverlapCount === 0` & QA 3 phép đo
- **Profile:** `public-open` | **Ưu tiên:** P0 | **Wave:** 2 | **Blocked by:** `TK-08`
- **Phạm vi:**
  - Chặn cứng nguồn cầu nối `en → ja ∩ vi`, đảo chiều `vi → ja`, `tatoeba-*`, dịch máy và giấy phép `NC`/`ND`.
  - Tiền lọc ở cấp từng nghĩa trong `sensesVi` và `sensesEn` (giữ nghĩa sạch, ghi log `rejectedSenses` cho nghĩa lỗi; chỉ loại mục từ khi cả hai lớp đều rỗng).
  - Sửa `infra/scripts/src/dict-pack.ts:260-264`: khi `minnaOverlapCount === 0`, trả `minnaCrossCheckPassRate: null` và `minnaCrossCheckStatus: "unmeasured"` thay vì `1`.
  - Hợp nhất 4 nguồn mở sạch (chạy được trên checkout công khai không cần `infra/content/n4/vocabulary.json`): `JMdict common` (`sensesEn`, POS, `vi`/`vt`), `TUFS` (chỉ dùng `word|reading` tìm ứng viên, chỉ gắn `sensesVi` sau khi khớp sense/POS/tự–tha hoặc đã duyệt tay), `vi.wiktionary` mục Nhật→Việt gốc (đủ `attribution`), `TALPCo` (`examples` tách riêng).
  - Xuất `dict-javi-core.json.gz` (thống nhất với `TK-19`) kèm đủ 3 phép đo QA độc lập (`coverageN4`/`coverageN3`, `humanReviewedSenses`, `stratifiedSample`) luôn ghi rõ mẫu số khi `"unmeasured"`.
- **Acceptance Criteria:**
  - [ ] `minnaOverlapCount === 0` trả `null` + `"unmeasured"` (không bao giờ trả `1`).
  - [ ] Mục có 1 nghĩa Việt sạch + 1 nghĩa tiếng Anh lọt vào `sensesVi` giữ lại nghĩa sạch và ghi log `rejectedSenses`.
  - [ ] Nguồn bridge/reverse/NC/ND bị chặn cứng; `TALPCo` chỉ vào `examples`.
  - [ ] Gói đầu ra v2 hợp lệ 100% qua `validateDictPack`.
- **Rủi ro & Kiểm soát:** Mọi chỉ số chưa đo đều mang `null` + `"unmeasured"`, không sinh số giả.
- **Cổng nghiệm thu:** `infra/scripts/src/dict-pack.test.ts`, `pnpm --filter @luyen/infra-scripts typecheck` xanh.

#### `TK-10` — Sửa ranking & tối ưu p95 `search.ts` (`< 50 ms`) + UI nhãn nguồn 2 lớp
- **Profile:** `public-open` | **Ưu tiên:** P0 | **Wave:** 2 | **Blocked by:** `TK-08`
- **Phạm vi:**
  - Sửa `frontend/src/core/dictionary/search.ts:172,229`: nâng `dict-ext` exact-match từ `400` lên `800` (cao hơn `minna` prefix `600`), giữ `minna` exact `1000`, `dict-ext` prefix `350`, `minna` contains `300`, `dict-ext` contains `150`, tie-breaker `+20` khi có `sensesVi`.
  - Đọc cả `sensesVi` + `sensesEn`, truyền `meaningLang: "vi" | "en"` và chuyển tiếp `jlpt` (chỉ khi có bằng chứng nguồn `tanos`) sang `UnifiedSearchHit`, tối ưu `search()` (tách dựng index khỏi truy vấn, gom theo bucket bậc điểm) để đạt `p95 < 50 ms` trên 42.000 mục cho đủ truy vấn exact/prefix/contains/kana/romaji/Anh.
  - Cập nhật `GlobalSearchDialog.tsx`, `WordLookupHost.tsx` (truyền `meaningLang` vào sổ tay/cloze để không gắn nhầm nghĩa tiếng Anh vào `meaningVi`) và `QuickLookupPage.tsx:334`: hiển thị badge `Tiếng Anh · JMdict`, `Nguồn Wiktionary` (parse chặt URL `https://vi.wiktionary.org/wiki/...` hoặc `/w/index.php?...`, phiên bản, `CC-BY-SA-4.0 ShareAlike`; giữ cửa sổ `quick-lookup` không mở rộng quyền `opener:`), `TUFS · CC-BY-4.0`, và tối đa 2 câu ví dụ `TALPCo`.
- **Acceptance Criteria:**
  - [ ] `dict-ext` exact-match (`800`) luôn xếp trên `minna` prefix (`600`).
  - [ ] Benchmark 42.000 mục (50 truy vấn đa dạng) đạt `p95 < 50 ms`.
  - [ ] UI hiển thị đúng badge `Tiếng Anh · JMdict` và `Nguồn Wiktionary` kèm link/phiên bản/ShareAlike.
  - [ ] Giữ nguyên Timed Exam Lock (`examLocked === true`) và kích thước bấm `min-h-11`.
- **Rủi ro & Kiểm soát:** Chỉ cho phép URL bắt đầu bằng `https://vi.wiktionary.org/` khi render `<a href>` (chống XSS `javascript:`).
- **Cổng nghiệm thu:** `search.test.ts`, `GlobalSearchDialog.test.tsx`, `WordLookupHost.test.tsx`, `pnpm typecheck` xanh.

#### `TK-11` — Quy trình duyệt tay Hán Việt cấp từng chữ Kanji & Chặn ghép máy móc *kunyomi*/*ateji*
- **Profile:** `public-open` | **Ưu tiên:** P1 | **Wave:** 3 | **Blocked by:** `TK-08`, `TK-09`, `TK-10`
- **Phạm vi:**
  - Chặn tuyệt đối nguồn `KanjiDictVN` ở mọi script đóng gói.
  - Tạo `infra/scripts/src/hanviet-candidates.ts` đối chiếu `Unihan_Readings.txt` (`kVietnamese`, `Unicode-3.0`, provisional) và `kanjidic2.xml` (`r_type="vietnam"`, `CC-BY-SA-4.0`) để sinh hàng chờ duyệt tay (`status: "pending_review"`, `agreed: boolean`). Chỉ nạp `hanviet-reviewed.json` (`status: "reviewed"`) khi build gói.
  - Cập nhật `dict-pack.ts`: không gắn `hanViet` từ ứng viên chưa duyệt; không tự ghép Hán Việt cho mục có `ateji`/`gikun` hoặc okurigana.
  - Sửa `deriveHanViet` trong `frontend/src/components/lookup/WordLookupHost.tsx:58-67,140-141`: không để `primaryHit?.hanViet` chưa duyệt từ gói cũ đi trước rule duyệt mới; chỉ trả Hán Việt cho chữ Kanji đơn đã duyệt hoặc từ ghép có sẵn trong `pack.compounds`, chấm dứt việc ghép máy móc cho `今日`, `大人`, `食べる`.
- **Acceptance Criteria:**
  - [ ] `hanviet-candidates.ts` tách rõ `agreed: true/false` và fail-fast nếu có tham chiếu `KanjiDictVN`.
  - [ ] `dict-pack.ts` từ chối gắn `hanViet` chưa có `status: "reviewed"` hoặc thuộc `ateji`/`gikun`/okurigana.
  - [ ] `WordLookupHost` giữ nguyên Hán Việt cho 118 Kanji N4 + 388 từ ghép N4, nhưng không ghép máy móc cho `今日`, `大人`, `食べる`.
- **Rủi ro & Kiểm soát:** Bảo toàn toàn bộ dữ liệu Hán Việt đã duyệt của giáo trình N4.
- **Cổng nghiệm thu:** `hanviet-candidates.test.ts`, `dict-pack.test.ts`, `WordLookupHost.test.tsx`, `pnpm typecheck` xanh.

---

### Phân hệ 4: WASM Tokenizer thuần `BSD-3-Clause`, Vá SUW & Sửa nhãn JLPT

#### `TK-12` — Nạp CSV `UniDic CWJ 2.1.2 kana-accent`, bổ trợ từ ghép & làm sạch giấy phép `BSD-3-Clause`
- **Profile:** `public-open` (nạp thêm từ ghép giáo trình N4/N3 khi bật `personal-study`) | **Ưu tiên:** P0 | **Wave:** 2 | **Blocked by:** `TK-01`
- **Phạm vi:**
  - Tạo `infra/scripts/src/tokenizer-unidic.ts`: ghim rõ tên archive và SHA-256 độc lập cho `unidic-cwj-2.1.2` (`kana-accent`) và `naist-jdic-0.6.3b-20111013` (fail-fast khi lệch hash).
  - Parse CSV UniDic khóa cứng cột **`kana`** (`f[17]`, chỉ số zero-based `21` sau 4 cột đầu), **cấm đọc `pron`** (`f[9]`, chỉ số `13`), trích `aType` (`f[23]`, chỉ số `27`) thành `pitch?: number[]`; thêm parser & test thật cho `NAIST-jdic` (`EUC-JP`, `%f[7]`).
  - Hợp nhất từ ghép theo tầng ưu tiên tường minh (Tầng 1 từ ghép đã duyệt → Tầng 2 từ ghép đa chữ `NAIST-jdic 0.6.3b` → Tầng 3 `UniDic`), **tuyệt đối không so sánh `cost` chéo** giữa UniDic và NAIST-jdic.
  - Sửa `infra/scripts/src/tokenizer-pack.ts`: xóa sạch chữ `IPADIC` khỏi `NOTICE_TOKENIZER_BSD3_TEXT` và `descriptionVi`, nâng định dạng lên `"bsd3-unidic-compact-v2"`, cấm trường `jlpt` (Tanos `CC-BY`) trong payload `BSD-3-Clause`.
- **Acceptance Criteria:**
  - [ ] Fail-fast khi SHA-256 của bất kỳ archive nguồn nào lệch hash ghim.
  - [ ] Test bằng hàng CSV thật của cả UniDic lẫn NAIST-jdic (`EUC-JP`, dấu nháy, `aType="0,2"`): `東京 → トウキョウ/とうきょう`, `先生 → センセイ/せんせい`, `お母さん → オカアサン/おかあさん`, `コーヒー → コーヒー`.
  - [ ] Không có phép so sánh `cost` chéo giữa UniDic và NAIST-jdic.
  - [ ] 0 lần xuất hiện `IPADIC`; `validateTokenizerDictPayload` từ chối mọi payload `v2` có `jlpt` hoặc giấy phép khác `BSD-3-Clause`.
- **Rủi ro & Kiểm soát:** Đối chiếu chỉ số cột `kana`/`aType` trực tiếp với `dicrc` của `unidic-cwj-2.1.2`.
- **Cổng nghiệm thu:** `tokenizer-pack.test.ts`, `pnpm --filter @luyen/infra-scripts typecheck` xanh.

#### `TK-13` — Vá `tokenizer.worker.ts` (Kanji lạ & từ ghép) và sửa nhãn JLPT trong `localReader.ts` + `LocalReaderPage.tsx`
- **Profile:** `public-open` | **Ưu tiên:** P0 | **Wave:** 3 | **Blocked by:** `TK-10`, `TK-12`
- **Phạm vi:**
  - Sửa `frontend/src/adapters/worker-bridge/tokenizer.worker.ts:104-200`: xử lý từ cùng mặt chữ nhiều cách đọc (ghi nhận mơ hồ thay vì để thứ tự file ghi đè im lặng trong `Map`); vá nhánh OOV `KANJI_RUN_RE` (dòng `188`) chỉ tiến từng ký tự OOV để không nuốt từ đã biết phía sau (test `鬱図書館` phải tách `鬱` [reading `""`] + `図書館` [`としょかん`]); với chuỗi Kanji không có trong từ điển, trả `readingHiragana: ""`; hỗ trợ `"bsd3-unidic-compact-v2"` (bỏ đọc `jlpt` từ payload BSD-3); bảo toàn 6 từ ghép dễ vỡ SUW (`日本語`, `図書館`, `大学生`, `留学生`, `自動車`, `お母さん`).
  - Sửa `frontend/src/core/reader/localReader.ts:69-120`: xóa sạch suy luận ép `minna-* → n4` và `dict-ext → n3-plus`; bổ sung `levelBadge?: TokenLevelBadge` phân rõ `{ kind: "curriculum", label: "Bài X · Minna" }` và `{ kind: "tanos-estimate", label: "N3 ước tính (Tanos)" }` (chỉ gắn khi có bằng chứng nguồn `tanos`), bỏ nhãn khi thiếu căn cứ; không tạo `<ruby>` khi `readingHiragana === ""`.
  - Cập nhật `LocalReaderPage.tsx`: chú giải màu phân biệt giáo trình vs ước tính Tanos (kèm ghi chú Japan Foundation & JEES không công bố danh sách chính thức từ 2010), gắn `title`/`data-level-source`, truyền `reading: undefined` khi Kanji lạ.
- **Acceptance Criteria:**
  - [ ] Kanji lạ (`鬱病`) trả `readingHiragana: ""`, không render `<rt>` lặp lại Kanji; `鬱図書館` không nuốt từ đã biết `図書館`.
  - [ ] Longest-match giữ nguyên 6 từ ghép dễ vỡ SUW (`日本語`, `図書館`, `大学生`, `留学生`, `自動車`, `お母さん`).
  - [ ] `localReader.ts` không còn nhánh ép `minna-* → n4` hay `dict-ext → n3-plus`.
  - [ ] Kiểm tra tĩnh SEC-E12-01 (0 `fetch`/`XHR`/`importScripts`/`eval` trong worker) vẫn xanh.
- **Rủi ro & Kiểm soát:** Xác minh bấm vào Kanji lạ trên `/tu-doc` vẫn mở `WordLookupHost` tra theo `surface` bình thường.
- **Cổng nghiệm thu:** `tokenizerClient.test.ts`, `localReader.test.ts`, `LocalReaderPage.test.tsx`, `pnpm typecheck` xanh.

#### `TK-14` — Milestone v0.5+ (tách riêng): `lindera-wasm` (`MIT`) + từ điển rời cắt gọn + lớp gộp từ ghép
- **Profile:** `public-open` *(Milestone v0.5+, không chặn release đợt này)* | **Ưu tiên:** P2 | **Wave:** 4 | **Blocked by:** `TK-12`, `TK-13`
- **Phạm vi:**
  - Nâng cấp đồng bộ `ExtensionFormat` (thêm format bundle mới ngoài `"json" | "json-gzip" | "tar-opus"`), installer `dexieExtensionStore.ts`, giao thức Worker `init` phân biệt v1–v2 (nhận nhiều entry + `entrySha256` độc lập), giới hạn giải nén và kiểm đỉnh bộ nhớ trên WebView thật.
  - Tạo `infra/scripts/src/tokenizer-lindera.ts` đóng gói tách rời `lindera.wasm` (`MIT`) + `dict.bin` (`UniDic CWJ 2.1.2` cắt gọn `<= 12 MB` nén, `BSD-3-Clause`) + `compounds.json`, kèm `meta.entrySha256` cho từng tệp (không dùng `embedded://`).
  - Tạo `frontend/src/core/reader/compoundMerge.ts` gộp cửa sổ 2–3 token SUW liên tiếp khớp bảng từ ghép, bảo toàn 100% bất biến offset chuỗi gốc.
  - Mở khóa nhánh `isWasmBinary` trong `tokenizer.worker.ts` (kiểm SHA-256 từng entry trong Worker, trích cột `kana` `details[17]`, fallback về compact JSON hoặc `wasm-unavailable` khi OOM; chỉ mở `wasm-unsafe-eval` trong CSP ở phạm vi hẹp nhất khi phát hành v0.5+).
- **Acceptance Criteria:**
  - [ ] Không dùng `embedded://`; fail-closed nếu thiếu `dict.bin` hoặc lệch bất kỳ SHA-256 nào.
  - [ ] `mergeSuwCompounds` bảo toàn 100% chuỗi gốc, không gộp qua khoảng trắng/dấu câu.
  - [ ] SEC-E12-01 vẫn xanh; benchmark thật 5.000 ký tự `< 500 ms`; có test hồi quy OOM fallback và `dispose()` giải phóng bộ nhớ.
- **Rủi ro & Kiểm soát:** Xác nhận chỉ số mảng `details[17]` (`kana`) trên đúng bản `lindera-wasm` v7.x thật.
- **Cổng nghiệm thu:** `tokenizer-lindera.test.ts`, `compoundMerge.test.ts`, `tokenizerClient.test.ts`, `pnpm typecheck` xanh.

---

### Phân hệ 5: KanjiVG đa gói, Đồng bộ Bounding Box & Gói rời RADKFILE Phần 1

#### `TK-15` — KanjiVG đa gói (N4 / N3 / Jōyō), Fail-fast thiếu SVG & Lọc Jōyō bằng KANJIDIC2 `<grade>`
- **Profile:** `public-open` | **Ưu tiên:** P0 | **Wave:** 2 | **Blocked by:** `TK-01`, `TK-04`
- **Phạm vi:**
  - Tách `resolveTargetKanji` và `parseJoyoFromKanjidic2` trong `infra/scripts/src/kanjivg-pack.ts`: hỗ trợ `kanjivg-n4` (118 chữ), `kanjivg-n3` (330 chữ, sửa `level` từ `"all"` thành `"n3"` tại dòng `534`), `kanjivg-joyo` (lọc `<grade>` ∈ `{1,2,3,4,5,6,8}`, **bắt buộc** đối chiếu tập code point với danh sách 2.136 chữ Bunkacho, báo rõ chữ thiếu/thừa). **Cấm đọc `<jlpt>`** và cấm trộn dữ liệu KANJIDIC2 vào `kanjivg-*.json.gz`.
  - Xóa `continue` im lặng khi thiếu SVG (`kanjivg-pack.ts:508`), gom toàn bộ chữ/codepoint thiếu rồi ném lỗi fail-fast.
  - Cập nhật `NOTICE_KANJIVG_TEXT` (`r20260714`, `kanjivg-20260714-main.zip`, `CC-BY-SA-3.0`, mô tả chuyển đổi sang JSON stroke paths & radical trees).
  - Thêm `"kanjivg-n3"` vào `EXTENSION_PACK_IDS` (`frontend/src/core/extensions/types.ts`) và `KANJIVG_PACK_IDS` (`frontend/src/adapters/extensions/kanjivgSource.ts`).
- **Acceptance Criteria:**
  - [ ] `resolveTargetKanji` trả đúng 118 (N4), 330 (N3), 2.136 (Jōyō đối chiếu Bunkacho).
  - [ ] 0 lệnh đọc `<jlpt>` trong `kanjivg-pack.ts`; fail-fast khi thiếu `>= 1` tệp SVG.
  - [ ] `NOTICE_KANJIVG_TEXT` ghi rõ `r20260714` và `JSON stroke paths`; CLI hỗ trợ `--pack=kanjivg-n4|kanjivg-n3|kanjivg-joyo|all`.
- **Rủi ro & Kiểm soát:** Không ghi tệp `.json.gz` dở dang khi có SVG thiếu.
- **Cổng nghiệm thu:** `kanjivg-pack.test.ts`, `kanjivgSource.test.ts`, `pnpm typecheck` xanh.

#### `TK-16` — Đồng bộ chuẩn hóa tọa độ Bounding Box giữa `kanjivg-pack.ts` & `strokeMatcher.ts` + Test SVG thật
- **Profile:** `public-open` | **Ưu tiên:** P0 | **Wave:** 3 | **Blocked by:** `TK-15`
- **Phạm vi:**
  - Tách `sampleSvgPathRaw(d, count = 16)` trong `kanjivg-pack.ts` (không chia cố định `109`), gọi trực tiếp `normalizeDrawnStrokes` từ `frontend/src/core/kanji/strokeMatcher.ts` cho toàn bộ chữ Kanji (làm tròn `Math.round` về `[0..100]`).
  - Thêm `coordSpace?: "viewbox-109" | "bbox-100"` vào `KanjiVgPack` (`frontend/src/core/kanji/kanjivgTypes.ts`); gắn `"bbox-100"` khi build mới; trong `kanjivgSource.ts`, tự chuẩn hóa lại một lần lúc nạp cache nếu gặp gói cũ thiếu `coordSpace === "bbox-100"`.
  - Bổ sung test trên SVG KanjiVG thật (`一`, `日`, `木`, `休`, `食`): nét thuận chiều có nhiễu đứng `#1` với `score > 0.85`; nét đảo chiều có điểm thấp hơn rõ rệt (`reversedScore < forwardScore - 0.15`). Giữ nguyên vai trò gợi ý chữ trên `GenkoyoshiCanvas.tsx`.
- **Acceptance Criteria:**
  - [ ] Build-time và runtime dùng chung một hàm chuẩn hóa bounding box `[0..100]`, xử lý an toàn chữ 1 nét thẳng ngang/dọc (`一`, `丨`, không `NaN`/`Infinity`).
  - [ ] Gói cũ thiếu `coordSpace` được tự chuẩn hóa ngược trong `kanjivgSource.ts`.
  - [ ] Test 5 chữ SVG thật đạt yêu cầu cả nét thuận lẫn nét đảo chiều.
- **Rủi ro & Kiểm soát:** Giữ số nguyên `0..100` để kích thước JSON sau gzip không phình.
- **Cổng nghiệm thu:** `kanjivg-pack.test.ts`, `strokeMatcher.test.ts`, `kanjivgSource.test.ts`, `GenkoyoshiCanvas.test.tsx` xanh.

#### `TK-17` — Gói rời tùy chọn `radicals-edrdg` (chỉ RADKFILE/KRADFILE Phần 1) & UI *"Thành phần tra cứu"*
- **Profile:** `public-open` | **Ưu tiên:** P1 | **Wave:** 3 | **Blocked by:** `TK-15`
- **Phạm vi:**
  - Tạo `infra/scripts/src/radicals-pack.ts`: chỉ chấp nhận đúng member Phần 1 đã ghim SHA-256 từ archive EDRDG (`radkfile` / `kradfile`, 253 thành phần, hỗ trợ UTF-8 và giải mã `euc-jp` nghiêm ngặt fail-fast nếu thấy `\uFFFD`), **chặn cứng** mọi dấu hiệu `RADKFILE2` / `KRADFILE2` / `Jim Rose` và tệp gộp. Gắn cờ `isKatakanaSubstitute` + `noteVi` cho nhóm ký hiệu Katakana thay thế (`コ`, `マ`, `ノ`, `ン`, `ユ`, `ヨ`, `ハ`...). Xuất `radicals-edrdg.json.gz` + `NOTICE-RADICALS-EDRDG.txt` (`CC-BY-SA-4.0`).
  - Đăng ký `"radicals-edrdg"` trong `EXTENSION_PACK_IDS`; tạo `radicalsTypes.ts`, `radicalsValidate.ts`, `radicalsSource.ts` (`filterKanjiByComponents`).
  - Tạo `RadicalLookupPanel.tsx` gắn vào `KanjiLibraryPage.tsx`: tiêu đề bắt buộc **"Thành phần tra cứu"** (không ghi "214 bộ thủ Khang Hi"), hiện chú thích ký hiệu Katakana thay thế, và giữ `/kanji/tra-cuu` chạy bình thường khi chưa cài gói.
- **Acceptance Criteria:**
  - [ ] Parse đúng RADKFILE Phần 1 (253 thành phần), fail-fast nếu thấy `RADKFILE2`/`KRADFILE2`/`Jim Rose` hoặc `\uFFFD`.
  - [ ] UI ghi đúng **"Thành phần tra cứu"**, có chú thích ký hiệu Katakana thay thế, lọc giao tập Kanji khi chọn nhiều thành phần.
  - [ ] Chưa cài gói thì `/kanji/tra-cuu` không báo lỗi runtime.
- **Rủi ro & Kiểm soát:** Không nhúng tĩnh 253 thành phần vào bundle frontend; tải động qua `extensionPackStore`.
- **Cổng nghiệm thu:** `radicals-pack.test.ts`, `radicalsValidate.test.ts`, `radicalsSource.test.ts`, `RadicalLookupPanel.test.tsx`, `pnpm typecheck` xanh.

---

### Phân hệ 6: Ghi công, Cổng QA Gói thật & Cấu hình `graphify`

#### `TK-18` — Đồng bộ ghi công (`NOTICE`, `AboutPage.tsx`) và Tauri `opener:allow-open-url` (Desktop + Mobile)
- **Profile:** `public-open` (kèm mục chú thích riêng cho gói tùy chọn ngoài `public-open`) | **Ưu tiên:** P0 | **Wave:** 4 | **Blocked by:** `TK-01`, `TK-04`, `TK-09`, `TK-12`, `TK-15`, `TK-17`
- **Phạm vi:**
  - Cập nhật `NOTICE` gốc repo: sửa URL `KANJIDIC2`, ghi duyệt cấp tệp cho `Kanjium` (`accents.txt`) và `Kanji alive` (bộ ghi âm ví dụ), cập nhật `KanjiVG r20260714`, `RADKFILE/KRADFILE phần 1`, `dict-javi-core` (`JMdict`, `TUFS`, `TALPCo`, `vi.wiktionary`, `Kaikki`, `Unihan`), xóa sạch `IPADIC` và `KanjiDictVN`, tách `tanos.co.uk` (`CC-BY`) khỏi `BSD-3-Clause` (`UniDic` + `NAIST-jdic`), ghi mục tùy chọn ngoài `public-open` cho `VOICEVOX Nemo`.
  - Cập nhật `frontend/src/pages/AboutPage.tsx`: xóa sạch `IPADIC`, đồng bộ đầy đủ `<ExternalLink>` tới toàn bộ nguồn mở đã chốt.
  - Đồng bộ danh sách `opener:allow-open-url` khớp 100% giữa `desktop/src-tauri/capabilities/default.json`, `mobile/src-tauri/capabilities/default.json` và tập URL thực tế sau khi render `AboutPage.tsx` (bắt cả link động `href={nativeReleases}` tại `AboutPage.tsx:111`; giữ nguyên pattern OAuth Supabase ở phần tử đầu; giữ nguyên test cấm quyền `opener:` trên cửa sổ `quick-lookup`).
  - Chốt đường dẫn mục/phiên bản `vi.wiktionary.org` được phép mở từ màn hình chính (HTTPS, hostname chính xác, không credentials, đường dẫn `/wiki/` hoặc `/w/index.php`).
  - Cập nhật `tests/mobile/android-release.test.mjs` và mở rộng `tests/desktop/capability-contract.test.mjs` thành contract test chặn hồi quy tự động.
- **Acceptance Criteria:**
  - [ ] `NOTICE` và `AboutPage.tsx` có 0 lần xuất hiện `IPADIC` hay `KanjiDictVN`.
  - [ ] Danh sách URL `opener:allow-open-url` giữa Desktop, Mobile và `AboutPage.tsx` khớp 1-1.
  - [ ] `NOTICE_KANJIVG_TEXT` khớp `NOTICE` gốc (`r20260714`, `JSON stroke paths`).
- **Rủi ro & Kiểm soát:** Không thêm wildcard lỏng lẻo vào Tauri capability allowlist.
- **Cổng nghiệm thu:** `node --test tests/desktop/capability-contract.test.mjs tests/mobile/android-release.test.mjs`, `pnpm typecheck`, `pnpm check` xanh.

#### `TK-19` — Lắp ghép Catalog theo Profile, Cổng QA thực chứng trên gói thật & E2E Offline Flashcard
- **Profile:** `public-open` *(bổ sung nhánh kiểm duyệt mù Nemo khi chạy `personal-study`)* | **Ưu tiên:** P0 | **Wave:** 4 | **Blocked by:** `TK-02`, `TK-05`, `TK-10`, `TK-13`, `TK-16`, `TK-18`
- **Phạm vi:**
  - Khép kín đường từ artifact đã dựng → tập hợp `extensions-index.json` theo profile (ghim phiên bản, định dạng thực `.json.gz`/`.tar`, URL phân phối khớp CSP `frontend/public/_headers:2`, SHA-256, `sizeBytes`, `uncompressedSizeBytes`, license) → cài thử ít nhất 1 gói thật qua catalog runtime. Release gate fail-fast nếu thiếu artifact bắt buộc.
  - Tạo `infra/scripts/src/qa-real-packs.ts` (`pnpm --filter @luyen/infra-scripts qa:real-packs`, gọi trực tiếp trong chuỗi verify): nạp artifact thật `dict-javi-core.json.gz` (30k–42k mục) và `tokenizer-wasm`, tách thời gian dựng index khỏi p95 truy vấn (`search()` trên đủ nhóm exact/prefix/contains/kana/romaji/Anh và tokenizer trên đầu vào 5.000 ký tự), fail-fast nếu `dict` p95 `>= 50 ms`, `tokenizer` p95 `>= 150 ms`, hoặc gói `> 104_857_600` bytes; hỗ trợ cờ `--nemo-sheet` kiểm phiếu duyệt mù Nemo (khi chạy nhánh `personal-study` có `TK-06`).
  - Mở rộng `tests/web/audio-choukai.spec.ts`: cài clip Opus thật vào store, mở thẻ `/tu-vung` khi online (vì Playwright đặt `serviceWorkers: "block"`), ngắt mạng `context.setOffline(true)` ngay trước khi bấm `flashcard.speak_button`, xác nhận phát đúng `blob:`/`offline-opus` với 0 request mạng mới và giữ nguyên trạng thái lật thẻ; bổ sung smoke kiểm tra `/tu-doc` và `/tra-nhanh`.
- **Acceptance Criteria:**
  - [ ] Catalog `extensions-index.json` khớp 1-1 với artifact thật và CSP Web; cài đặt thử ít nhất 1 gói thật từ catalog thành công.
  - [ ] `qa:real-packs` chạy trực tiếp trên byte phát hành, đo p95 thật: `dict < 50 ms` (trên `search()`), `tokenizer < 150 ms` (5.000 ký tự), xuất báo cáo JSON có SHA-256 và timestamp.
  - [ ] E2E `audio-choukai.spec.ts` xanh ở chế độ offline, xác nhận phát nguồn `blob:`/`offline-opus` (không rơi về lỗi/Web Speech im lặng), 0 network request mới và khôi phục `setOffline(false)` trong `finally`; `/tu-doc` và `/tra-nhanh` xanh.
- **Rủi ro & Kiểm soát:** Đo trên artifact thật sau warm-up 5 lượt, không dùng fixture 10 dòng giả; không để `TK-06` (Nemo tùy chọn) chặn release `public-open`.
- **Cổng nghiệm thu:** `pnpm --filter @luyen/infra-scripts test`, `pnpm packs:gate:public-open`, `pnpm --filter @luyen/infra-scripts qa:real-packs`, `pnpm build`, `pnpm e2e:web audio-choukai.spec.ts` xanh.

#### `TK-20` — Cấu hình `.graphifyignore` loại trừ `infra/content/` và `infra/packs/`
- **Profile:** `public-open` | **Ưu tiên:** P1 | **Wave:** 1 | **Blocked by:** Không
- **Phạm vi:**
  - Tạo `.graphifyignore` ở gốc repo (không dùng `.graphifyinclude` đã bị bỏ) loại trừ `infra/content/`, `infra/packs/`, `frontend/public/packs/`, `infra/dataset_n4_minnanihongo/`, `infra/dataset_n3/`, `infra/dataset_n4_exams/`, `infra/de_jlptn4/`, `infra/de_jlptn4_2/`, `playwright-report/`, `test-results/`.
  - Thêm test hồi quy sạch chạy trên checkout CI (`tests/repo/graphify-ignore.test.mjs`, đăng ký vào danh sách `node --test` của `ci.yml`) xác nhận tồn tại `.graphifyignore` đủ quy tắc và không có `.graphifyinclude` (không phụ thuộc `graphify-out/.graphify_python` vốn bị `.gitignore`).
  - Tách riêng bước thao tác máy dev cục bộ (tùy chọn khi có `graphify` CLI): kiểm tra `graphify.detect.detect(Path("."))` trả 0 tệp trong `infra/content/` và `infra/packs/`, rồi chạy `graphify update .`.
- **Acceptance Criteria:**
  - [ ] `.graphifyignore` tồn tại ở gốc repo, phủ đủ `infra/content/`, `infra/packs/`, `frontend/public/packs/`.
  - [ ] `node --test tests/repo/graphify-ignore.test.mjs` chạy xanh trên checkout CI sạch (không cần `graphify-out/`).
  - [ ] Không loại trừ nhầm `infra/scripts/src/` hoặc `docs/`.
- **Rủi ro & Kiểm soát:** Không tạo `.graphifyinclude` và không để CI phụ thuộc vào thư mục `graphify-out/` đã ignore.
- **Cổng nghiệm thu:** `node --test tests/repo/graphify-ignore.test.mjs` xanh trong CI; máy dev chạy `graphify.detect` trả `OK`.

---

## 6. Bảng Cổng Nghiệm Thu (Quality Gates) theo 2 Profile & Tiêu chí Dừng

### 6.1. Cổng nghiệm thu theo Profile

*(Lưu ý Windows PowerShell 5.1: không nối chuỗi lệnh kiểm chứng bằng `;` mà không kiểm `$LASTEXITCODE`; chạy từng lệnh riêng hoặc kiểm `if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }`.)*

| Cổng kiểm tra | `public-open` *(Bắt buộc CI / Deploy / Releases)* | `personal-study` *(Chỉ chạy cục bộ trên máy chủ dự án)* |
| --- | --- | --- |
| **Build & Verify Packs** | `pnpm packs:build` rồi `pnpm packs:verify` | `pnpm packs:build:personal` rồi `pnpm packs:verify:personal` |
| **Biên giới `public-open`** | `pnpm packs:gate:public-open -- --dir frontend/public --dir frontend/dist` *(0 vi phạm trên cả `ci.yml`, `web-deploy.yml`, `native.yml`)* | Không áp dụng (bị chặn cứng nếu `CI=true`) |
| **Typecheck & Lint** | `pnpm typecheck` rồi `pnpm check` | `pnpm typecheck` rồi `pnpm check` |
| **Unit & Contract Tests** | `pnpm test` + `node --test tests/desktop/capability-contract.test.mjs tests/mobile/android-release.test.mjs tests/repo/graphify-ignore.test.mjs` | Toàn bộ unit test gồm `verify-n3.test.ts`, `voicevox-nemo.test.ts`, `nemo-spotcheck.test.ts` |
| **QA Gói thật (p95 & dung lượng)** | `pnpm --filter @luyen/infra-scripts qa:real-packs`: `dict` p95 `< 50 ms`, `tokenizer` p95 `< 150 ms`, mỗi gói `<= 100 MiB`, cài thử 1 gói thật | Bổ sung kiểm phiếu duyệt mù `nemo-spotcheck` (30–50 mẫu khó duy nhất, đủ 5 nhóm, khớp SHA-256 clip) |
| **Web Build & E2E** | `pnpm build` rồi `pnpm e2e:web` (gồm offline Flashcard trong `audio-choukai.spec.ts`, `/tu-doc`, `/tra-nhanh` và smoke iOS trên fixture tự soạn) | Chạy E2E đầy đủ (`1.182` từ N4 + N3) cục bộ rồi **bắt buộc** chạy lại `pnpm packs:build` và `pnpm packs:gate:public-open` để làm sạch workspace |

### 6.2. Tiêu chí dừng & bàn giao cuối cùng

1. Toàn bộ 20 Ticket (`TK-01`..`TK-20`) hoàn thành đủ Acceptance Criteria tương ứng với phạm vi đợt phát hành (các Ticket P2 `TK-06`, `TK-14` có thể phát hành ở đợt kế tiếp nếu tách milestone, nhưng mọi Ticket P0/P1 phải xanh 100% trước khi mở phát hành `public-open`).
2. Không còn bất kỳ lỗ hổng nào trong 6 lỗi thực chứng đã ghi nhận tại [tài liệu chốt](./2026-12-08-quyet-dinh-chot-bo-du-lieu-va-tai-nguyen.md).
3. Workspace cuối cùng ở trạng thái `public-open` sạch (`pnpm packs:gate:public-open` trả 0 vi phạm), `graphify` đã được cập nhật với `.graphifyignore` mới.
