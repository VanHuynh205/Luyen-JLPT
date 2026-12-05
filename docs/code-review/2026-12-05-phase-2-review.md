# Rà soát Phase 2 (Epic 8, 9, 10): FSRS-5, Audio Choukai & KanjiVG Offline

**Phạm vi:** `cb28678..8338cc4` (29 commit trên nhánh `master`, gồm commit khắc phục Wave 4 `8338cc4`).  
**Chế độ rà:** `open-code-review-delegate`, `differential-review`, `sharp-edges`, `spec-to-code-compliance` và `verification-before-completion`.  
**Tài liệu đối chiếu:** [2026-11-27-epic-8-fsrs-adaptive-va-nhac-hoc.md](../superpowers/plans/2026-11-27-epic-8-fsrs-adaptive-va-nhac-hoc.md), [2026-11-27-epic-9-audio-choukai-va-medianen.md](../superpowers/plans/2026-11-27-epic-9-audio-choukai-va-medianen.md), [2026-11-27-epic-10-kanjivg-va-viet-tay-offline.md](../superpowers/plans/2026-11-27-epic-10-kanjivg-va-viet-tay-offline.md), [2026-11-27-bao-mat-web-va-app-v2.md](../superpowers/plans/2026-11-27-bao-mat-web-va-app-v2.md), [2026-11-27-ke-hoach-qa-tester-v2.md](../superpowers/plans/2026-11-27-ke-hoach-qa-tester-v2.md), `DESIGN.md`, `AGENTS.md`.

## 1. Độ phủ rà soát

Đợt rà đầu tiên kiểm tra `142` tệp thay đổi của Epics 8, 9 và 10. Commit sửa lỗi `8338cc4` chạm `15` tệp (bổ sung thêm `4` tệp mới vào phạm vi diff), đưa tổng số tệp thay đổi lên `146`. Toàn bộ `146` tệp đều được đọc diff trực tiếp.

- `total_files`: **146**
- `reviewed_files`: **146**
- `skipped_files`: **0**
- `coverage_rate`: **100%**

## 2. Phát hiện & Khắc phục (Wave 4)

Đợt rà và chạy cổng tự động đầu tiên ghi nhận lỗi ở pgTAP, E2E hồi quy, 3 phát hiện mức Medium, 1 lỗi mức Low về giao diện Pitch Accent và lỗ hổng phụ thuộc Rust `cookie`. Nhóm đã xử lý toàn bộ trong commit `8338cc4` (`fix(phase-2): resolve pgTAP quota/RLS, E2E regressions, audio hook/toast bugs, and cookie audit`), sau đó rà lại 15/15 tệp và chạy lại cổng tự động.

| # | Mức độ trước sửa | Vấn đề | Khắc phục trong `8338cc4` | Trạng thái |
| --- | --- | --- | --- | --- |
| 1 | Blocking (pgTAP) | `audio_packs.test.sql` fail 2 ca (Test 6 kỳ vọng `42501` cho `UPDATE` nhưng RLS lọc 0 dòng; Test 10 dùng `generate_series(1,30) cross join lateral consume_audio_sign_quota(<const>)` không liên kết `g` nên Postgres chỉ đánh giá 1 lần); `user_mnemonics.test.sql` Test 10 kỳ vọng SQLSTATE `0A000` thay vì `54000` trên Postgres 17 cho `chr(0)`. | Đổi Test 6 sang chứng minh RLS 0 dòng `UPDATE` (giữ nguyên object gốc, 0 dòng bị đổi tên); liên kết biến `g` trong Test 10 để kiểm tra `remaining = 30 - g` từ lượt 1 đến 30 và `allowed = false, remaining = 0` ở lượt 31; cập nhật mã lỗi `54000` trong `user_mnemonics.test.sql`. | Đã đóng |
| 2 | Blocking (E2E) | `tests/web/auth-web-login.spec.ts:10` còn kiểm chuỗi cũ `microphone=()` thay vì `microphone=(self)` trong `_headers`; `tests/web/study-upgrades.spec.ts:3` chờ bộ chọn cũ `vocabulary.mark_known_button` sau khi đổi sang thanh FSRS 4 mức. | Cập nhật kiểm tra `_headers` sang `microphone=(self)`; cập nhật `study-upgrades.spec.ts` lật `[data-ocid="flashcard.card"]` rồi nhấn `[data-ocid="vocabulary.fsrs.rate_3"]`; đồng bộ `audio-choukai.spec.ts` theo sửa lỗi L1. | Đã đóng |
| 3 | Medium (M1) | `frontend/src/components/audio/SpeakButton.tsx:43-53` đọc `state.errorCode` trong closure trước khi bấm, khiến thông báo hướng dẫn tiếng Việt cho `missing-ja-voice` và `autoplay-blocked` không hiện ở lần lỗi đầu tiên. | Chuyển sang `useEffect` theo dõi `[state.status, state.errorCode]` có cờ `userTriggeredRef` để hiện thông báo ngay ở lần lỗi đầu tiên. | Đã đóng |
| 4 | Medium (M2) | `frontend/src/hooks/useAudio.ts:28-39,50-53` hủy `portRef.current` khi cleanup trong React StrictMode; lần remount thoát sớm và `play()` sau đó tạo adapter mới mà không đăng ký lại `setState`, làm trạng thái đứng ở `idle`. | Khởi tạo `createWebAudioAdapter()` ngay trong `useEffect` khi `portRef.current` rỗng trước khi gọi `subscribe(setState)`. | Đã đóng |
| 5 | Medium (M3, `SEC-E9-03`) | `validateTauriCspConfig` đã có unit test nhưng chưa gắn vào `infra/scripts/src/validate-native-env.mjs` để kiểm tra ghim chính xác project ref 20 ký tự cho CSP bản release. | Tách `infra/scripts/src/tauri-csp-contract.mjs` tương thích Node (re-export có kiểu ở `.ts`) và nối vào `validateNativeEnv` qua `TAURI_RELEASE_CSP` cùng cờ `--check-csp` / `cspConfigs` mà không phá hành vi CLI mặc định. | Đã đóng |
| 6 | Low (L1) | `frontend/src/components/vocabulary/Flashcard.tsx:212-218` hiển thị `<PitchBadge downstep={pitchAccent ?? 0} />` kể cả khi `pitchAccent` là `undefined`, gây hiện nhầm đường cao độ Heiban `[0]`. | Chỉ hiển thị `PitchBadge` khi `pitchAccent !== undefined`, kèm unit test trong `Flashcard.test.tsx`. | Đã đóng |
| 7 | Medium (Supply chain) | `cargo audit` báo `RUSTSEC-2026-0594` (mức 6.5) trên crate `cookie 0.18.2` ở cả `desktop/src-tauri/Cargo.lock` và `mobile/src-tauri/Cargo.lock`. | Nâng `cookie` từ `0.18.2` lên `0.18.3` ở cả hai tệp `Cargo.lock`. `cargo audit` trả 0 lỗ hổng. | Đã đóng |

### Tổng kết số lượng phát hiện cuối (`cb28678..8338cc4`)

- **Critical:** 0
- **High:** 0
- **Medium:** 0
- **Low:** 1 mở, 1 đã đóng
  1. `backend/supabase/functions/_shared/sign-audio-pack.ts:69-77` (`security/sharp-edges`): đã bổ sung ràng buộc chéo `packId` với tiền tố `objectPath` và kiểm thử Deno tương ứng (đã đóng).
  2. `infra/scripts/src/build-audio-packs.ts:60` và `infra/scripts/src/kanjivg-pack.ts:495` (`maintainability`): `createTarArchive` cắt ngắn tên dài hơn 100 byte thay vì báo lỗi hoặc dùng tiền tố USTAR; `writeKanjiVgPack` vẫn đọc `infra/content/n4/kanji.json` ngay cả khi `packId === "kanjivg-joyo"`.

## 3. Đánh giá bán kính ảnh hưởng (`differential-review`) & Tuân thủ bảo mật

### Bán kính ảnh hưởng chính

- `frontend/src/core/progress/index.ts` (29 điểm gọi, rủi ro cao): bổ sung `srs_cards`, `srs_reviews`, `user_mnemonics` vào `PROGRESS_KINDS`, `isState()` và bộ kiểm tra biên dữ liệu.
- `frontend/src/adapters/local-store/db.ts` (25 điểm gọi, rủi ro cao): giữ nguyên Dexie `v4` với đúng bộ chỉ mục cho `srsCards`, `srsReviews`, `extensionPacks`, `userMnemonics`, `notebooks`, `notebookItems`.
- `frontend/src/adapters/local-store/progress.ts` (6 điểm gọi, rủi ro cao): `purgeOwner` xóa nguyên tử đủ 10 bảng theo `owner` cùng các khóa cài đặt (`level`, `dailyGoal`, `srsMigrated`); cập nhật `hasGuestProgress`, `mergeGuest` và `applyPulledPage`.
- `frontend/src/adapters/extensions/` (5 điểm gọi, rủi ro cao): kiểm tra SHA-256 trên byte thô trước khi giải nén hoặc parse, ngắt luồng ngay khi vượt dung lượng, chặn decompression bomb (`gunzipWithLimit`), kiểm tra đường dẫn tar an toàn và khóa phạm vi `$APPDATA/extensions/**` trên `tauri-plugin-fs`.
- `frontend/src/hooks/useFuriganaPreference.ts` (4 điểm gọi) và `frontend/src/components/exam/RubyText.tsx` (3 điểm gọi, rủi ro trung bình): nâng cấp tương thích ngược từ boolean sang `FuriganaMode` và chỉ ẩn furigana từ ghép khi mọi chữ Kanji thành phần đã đạt ngưỡng vững.
- `frontend/src/adapters/supabase-sync/index.ts` (1 điểm gọi, rủi ro cao): giữ `MAX_PUSH_BATCH = 100`, cấu hình `cursorIdColumn` (`item_id` cho `srs_cards`, `id` cho `srs_reviews`, `kanji_id` cho `user_mnemonics`), `onConflict` và `ignoreDuplicates` khớp lược đồ Postgres.

Qua rà soát diff, không có kiểm tra bảo mật nào bị gỡ bỏ, không phát sinh sink XSS (`dangerouslySetInnerHTML`, `innerHTML`, `eval`), và bộ lọc prototype pollution (`__proto__`, `constructor`, `prototype`) được giữ nguyên ở SQL lẫn TypeScript.

### Bảng tuân thủ `SEC-E8..E10`, `SEC-T04/06/07/09/10` và `AGENTS.md`

| Kiểm soát / Quy tắc | Trạng thái | Bằng chứng trong mã nguồn & kiểm thử |
| --- | --- | --- |
| `SEC-E8-01`, `SEC-T07` (FSRS RLS, CHECK, `progress_lock`, batch <= 100) | Đạt | `20261127000200_srs_fsrs.sql`, `srs.test.sql` (pgTAP PASS), `core/srs/validate.ts`, `supabase-sync/index.ts`. |
| `SEC-E8-02`, `SEC-T04` (`purgeOwner` xóa sạch `srsCards`/`srsReviews`) | Đạt | `local-store/progress.ts`, `srs.test.ts`, `progress.test.ts`, `JLPT_LOCAL_AUTH=1` E2E (3/3 PASS). |
| `SEC-E8-03` (Nhắc học cục bộ không PII, quyền chỉ cho `"main"`) | Đạt (tự động) | `core/notifications/reminder.ts`, `localNotifications.ts`, `desktop` và `mobile` `capabilities/default.json`. |
| `SEC-E9-01` (SHA-256 byte thô, trần 100 MB, `$APPDATA/extensions/**`) | Đạt | `core/extensions/validate.ts`, `extensionTransport.ts`, `dexieExtensionStore.ts`, `nativeFsExtensionStore.ts`. |
| `SEC-E9-02`, `SEC-T06` (`audio-packs` riêng tư, RLS SELECT, 30/giờ, TTL 300s, `no-store`) | Đạt | `20261127000300_audio_packs_bucket.sql`, `sign-audio-pack.ts`, `audio_packs.test.sql` (pgTAP PASS), `functions.test.ts` (14/14 PASS). |
| `SEC-E9-03`, `SEC-T09` (Tauri `media-src`/`worker-src`, bỏ `wss://*`, lọc `MediaSession`, `_headers` `microphone=(self)`) | Đạt | `tauri-csp-contract.mjs`, `validate-native-env.mjs`, `tauri-csp-contract.test.ts`, `mediaSessionBridge.ts`, `frontend/public/_headers`. |
| `SEC-E10-01`, `SEC-T10` (0 `dangerouslySetInnerHTML`/`innerHTML`/`eval`, regex `d` chặt, <= 40 nét) | Đạt | Quét mã nguồn 0 sink; `svgSanitizer.ts`, `kanjivg-pack.ts`, `KanjiStrokePlayer.tsx`, `kanji-kanjivg.spec.ts`. |
| `SEC-E10-02`, `SEC-T04`, `SEC-T07` (`user_mnemonics` RLS, `progress_lock`, `1..1000`, `purgeOwner`) | Đạt | `20261127000400_user_mnemonics.sql`, `user_mnemonics.test.sql` (pgTAP PASS), `mnemonics.test.ts`, `local-store/progress.ts`. |
| `SEC-E10-03` (Web Worker tải lười `worker-src 'self'`, giới hạn 40x500, timeout 2.000 ms) | Đạt | `strokeMatcher.ts`, `strokeMatcher.worker.ts`, `strokeMatcherClient.ts`, `GenkoyoshiCanvas.tsx`, `kanji-kanjivg.spec.ts`. |
| Quy tắc `AGENTS.md` & giấy phép dữ liệu | Đạt | 0 tệp `.opus`/`.mp3` trong `frontend/public/packs/`; `/tien-do` giữ trạng thái trống không hiện `0%`; `/ngu-phap/$patternId` không có quiz; `KanjiQuizPage` khi `stage === "quiz"` không gắn link `/kanji/tra-cuu`; `AboutPage.tsx`, capabilities Desktop/Mobile và `android-release.test.mjs` ghi đủ Kanjium (`CC BY-SA 4.0`) và KanjiVG (`CC BY-SA 3.0`). |

## 4. Kết quả kiểm chứng tự động (chạy tươi trên `8338cc4`)

| Lệnh kiểm chứng | Exit | Kết quả thực tế |
| --- | ---: | --- |
| `pnpm install --frozen-lockfile` | `0` | Lockfile khớp, cài đủ phụ thuộc (chạy ở Wave 4 trước `8338cc4`, không đổi `pnpm-lock.yaml`). |
| `pnpm audit --prod --audit-level=high` | `0` | **0 vulnerabilities**. |
| `pnpm packs:build` & `pnpm packs:verify` (gồm `EXPERIMENTAL_LEVELS=1`) | `0` | Bảo toàn 100% ID N4 (`1.182` từ vựng, `118` kanji, `388` từ ghép từ `403` dòng nguồn, `148` ngữ pháp); **0** tệp `.opus`/`.mp3` trong `frontend/public/packs/`. |
| `pnpm typecheck` | `0` | `frontend` và `infra/scripts` đạt 0 lỗi. |
| `pnpm check` | `0` | Biome đạt trên `28` tệp `infra/scripts` và `235` tệp `frontend`. |
| `pnpm test` | `0` | `infra/scripts`: `12` tệp / **128 passed**; `frontend`: `62` tệp / **424 passed**; tổng `74` tệp / **552/552 passed**. |
| `node --test tests/mobile/android-release.test.mjs` | `0` | **12/12 passed**. |
| `node mobile/scripts/validate-scaffold.mjs --config-only` | `0` | `Mobile config contract verified.` |
| `pnpm dlx supabase@3.2.0 --workdir backend test db` | `0` | **5 tệp / 126/126 PASS** (`audio_packs`, `exam_attempts`, `progress`, `srs`, `user_mnemonics`). |
| `pnpm dlx deno@2.9.6 test --no-config --no-lock --node-modules-dir=none --allow-env backend/supabase/tests/functions.test.ts` | `0` | **14/14 passed, 0 failed**. |
| `pnpm build` | `0` | Chunk 3D `DeskHeroCanvas-lY6kCj8c.js` nặng `644.34 kB` raw, **`171.04 kB` (`0.167 MB`) gzip** (đạt ngưỡng `<= 3 MB`). `frontend/dist/_headers` chứa `Permissions-Policy: camera=(), microphone=(self), geolocation=(), payment=()`. |
| `pnpm e2e:web` & chạy lại `furigana-and-keigo.spec.ts` | `0` | Lần chạy đầy đủ đạt `65 passed, 4 skipped` (đủ 5 bộ test Phase 2: `fsrs-review`, `progress-streak-heatmap`, `adaptive-furigana`, `audio-choukai`, `kanji-kanjivg`) kèm 1 lỗi làm tròn subpixel thoáng qua trên Chromium ở `furigana-and-keigo.spec.ts:106` (`43.999969482421875` vs `>= 44`); chạy lại riêng `furigana-and-keigo.spec.ts` đạt **4/4 passed** (710ms). |
| `pnpm e2e:web tests/web/pwa-offline.spec.ts` | `0` | **1/1 passed**. |
| `JLPT_LOCAL_AUTH=1 pnpm e2e:web accounts.local.spec.ts account-mail.local.spec.ts` | `0` | **3/3 passed** sau khi khởi động lại `supabase_edge_runtime_luyen-jlpt`; khôi phục bản `pnpm build` mặc định ngay sau đó. |
| `cargo check --manifest-path desktop/src-tauri/Cargo.toml --locked` | `0` | Biên dịch kiểm tra `luyen-jlpt-desktop` thành công với `cookie v0.18.3` (32.52s). |
| `cargo check --manifest-path mobile/src-tauri/Cargo.toml --locked` | `0` | Biên dịch kiểm tra `luyen-jlpt-mobile` thành công (42.84s; kiểm chứng lại trên nhánh sửa `8338cc4`). |
| `cargo audit --file desktop/src-tauri/Cargo.lock` & `mobile/src-tauri/Cargo.lock` | `0` | **0 vulnerabilities** (7 cảnh báo cho phép không chặn trên cả hai lockfile). |
| `semgrep scan --config p/security-audit --quiet --metrics=off ...` | `0` | **0 findings** trên toàn bộ `frontend/src`, `backend/supabase/functions`, `desktop/src-tauri/src`, `mobile/src-tauri/src` và các tệp sửa trong `8338cc4`. |

## 5. Các mục kiểm tra thủ công và thiết bị vật lý còn chờ

Các kiểm chứng tự động cục bộ đều đã đạt. Những hạng mục cần thiết bị vật lý hoặc môi trường production dưới đây vẫn giữ trạng thái chờ (`- [ ]`) trong kế hoạch triển khai và bảng cổng QA:

1. **Nhắc học cục bộ và đồng bộ FSRS chéo thiết bị trên máy thật (Android 13+ / Windows):** Xác nhận thông báo lịch hẹn hiển thị đúng số thẻ đến hạn trên màn hình khóa mà không lộ email, tên đăng nhập hay ghi chú cá nhân; kiểm tra từ chối quyền thông báo trên Android 13+; và thử ôn 20 thẻ FSRS khi tắt mạng rồi đồng bộ sang thiết bị thứ hai.
2. **Audio nền `MediaSession` trên Android thật:** Xác nhận điều khiển phát/tạm dừng từ màn hình khóa khi tắt màn hình và đo độ trễ phát file Opus offline thực tế dưới `150 ms`.
3. **Cử chỉ chạm phát âm thanh trên iOS Safari PWA thật:** Xác nhận nút Loa và `ChoukaiPlayer` phát đúng trong sự kiện chạm mà không bị Safari chặn autoplay.
4. **Triển khai production cho `sign-audio-pack` và bucket `audio-packs`:** Áp migration lên dự án Supabase thật, tải gói audio lên bucket riêng tư `audio-packs` (`public = false`) và deploy Edge Function `sign-audio-pack` với cờ `--no-verify-jwt`.
5. **Đo dung lượng `.apk` release thực tế:** Xác nhận bản build release Android giữ kích thước `<= 30 MB` sau khi tích hợp `tauri-plugin-notification` và `tauri-plugin-fs`, đồng thời ghim đúng project ref 20 ký tự cho CSP release.

## 6. Quyết định sản phẩm đã chốt cho `v0.4.0`

- **Quyết định 1 (Quyền truy cập `audio-packs`):** Mọi tài khoản đã xác nhận email (`has_confirmed_email()`) đều được cấp quyền đọc bucket `audio-packs`; `sign-audio-pack` thực thi giới hạn `30 req/giờ/người dùng`, Signed URL TTL `300 giây`, và ràng buộc chéo `packId`/`objectPath`.
- **Quyết định 3 (Phạm vi công bố `v0.4.0`):** Bản phát hành `v0.4.0` tập trung vào nội dung N4 cốt lõi; hoãn công bố rộng rãi bộ tách từ WASM và gói audio Choukai cho đến khi phát hành gói nội dung thực tế.
