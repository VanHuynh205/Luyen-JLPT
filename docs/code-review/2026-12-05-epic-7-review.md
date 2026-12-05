# Rà soát Phase 1 Epic 7 (Đăng nhập Web, Luyện đề Đồng bộ, Furigana N4 1.1.0, Dark Mode, PWA & In-App Updater)

**Phạm vi:** `11cb3f4..e7ceefa` (nhánh `master`, gồm commit sửa lỗi đợt 1 `e7ceefa`).  
**Chế độ rà:** `open-code-review-delegate`, `differential-review`, `sharp-edges`, `spec-to-code-compliance` và `verification-before-completion`.  
**Tài liệu đối chiếu:** [2026-11-27-epic-7-auth-web-luyen-de-pwa.md](../superpowers/plans/2026-11-27-epic-7-auth-web-luyen-de-pwa.md), [2026-11-27-bao-mat-web-va-app-v2.md](../superpowers/plans/2026-11-27-bao-mat-web-va-app-v2.md), [2026-11-27-ke-hoach-qa-tester-v2.md](../superpowers/plans/2026-11-27-ke-hoach-qa-tester-v2.md), `DESIGN.md`, `AGENTS.md`.

## 1. Độ phủ rà soát

Đợt rà đầu tiên kiểm tra `107` tệp trong phạm vi triển khai Epic 7. Sau commit sửa lỗi `e7ceefa` (sửa `12` tệp, trong đó bổ sung `.github/workflows/ci.yml` và `package.json` vào diff), tổng số tệp thay đổi tăng lên `109` tệp và toàn bộ đều được đọc diff trực tiếp.

- `total_files`: **109**
- `reviewed_files`: **109**
- `skipped_files`: **0**
- `coverage_rate`: **100%**

## 2. Phát hiện & Khắc phục

Đợt rà và chạy cổng tự động đầu tiên ghi nhận 3 phát hiện cần sửa trước khi chốt Phase 1. Cả 3 mục đã được xử lý trong commit `e7ceefa` (`fix(epic-7): patch seroval audit, native Android metadata redirect, and prod env gate`), sau đó chạy lại kiểm chứng và rà diff 100% với 0 hồi quy.

| # | Mức độ trước sửa | Vấn đề | Khắc phục trong `e7ceefa` | Trạng thái |
| --- | --- | --- | --- | --- |
| 1 | Critical/High (Supply chain) | `pnpm audit --prod --audit-level=high` báo 6 lỗ hổng (2 Critical, 4 High) ở gói phụ thuộc bắc cầu `seroval` qua `@tanstack/react-router`. | Thêm `pnpm.overrides` `"seroval": ">=1.6.8"` trong `package.json` và cập nhật `pnpm-lock.yaml`. Chạy lại `pnpm audit --prod --audit-level=high` trả `0 vulnerabilities`. | Đã đóng |
| 2 | High / Medium (Android runtime) | `mobile/src-tauri/capabilities/android-update.json` bỏ `release-assets.githubusercontent.com` theo `SEC-E7-06`, nhưng `checkAndroidUpdate` vẫn tải `android-latest.json` qua `@tauri-apps/plugin-http` (`scopeRedirects: true`), nên lệnh chuyển hướng 302 của GitHub Releases sang `release-assets.githubusercontent.com` sẽ bị chặn trên máy Android thật. | Giữ nguyên `android-update.json` thu gọn. Thêm lệnh Tauri `fetch_android_update_metadata` (`mobile/src-tauri/src/android_updater.rs`, đăng ký ở `lib.rs`) gọi `@Command fun fetchUpdateMetadata` trong `ApkInstallerPlugin.kt` (`mobile/scripts/patch-android-manifest.mjs`) dùng chung `openVerifiedHttpsConnection` (HTTPS, chặn `userInfo`, tối đa 5 redirect trong 4 host GitHub cố định, trần `65.536` bytes, timeout 10 giây). Cập nhật `frontend/src/adapters/native/androidUpdate.ts` kèm unit test và mobile contract test. | Đã đóng |
| 3 | Low (CI & Env gate) | `infra/scripts/src/validate-web-env.mjs` cho phép `http://localhost` / `http://127.0.0.1` mà chưa có chế độ chặn riêng cho bản deploy production; `.github/workflows/ci.yml:42` gọi `deno test` thiếu `--allow-env`. | Thêm cờ `--production` (`{ production?: boolean }`) trong `validate-web-env.mjs` để từ chối mọi URL `http://` khi build production, truyền `--production` tại `.github/workflows/web-deploy.yml:39`, bổ sung unit test trong `validate-web-env.test.ts` và thêm `--allow-env` cho `deno test` trong `.github/workflows/ci.yml:42`. | Đã đóng |

### Tổng kết số lượng phát hiện cuối (`11cb3f4..e7ceefa`)

- **Critical:** 0
- **High:** 0
- **Medium:** 0
- **Low:** 2 (ghi nhận theo dõi, không chặn Phase 1)
  1. `frontend/vite.config.js:95` (`security`): biểu thức `NetworkOnly` của Workbox `/^https:\/\/[^/]+\.supabase\.co\//i` đạt chuẩn `SEC-E7-04` cho domain Supabase mặc định, nhưng sẽ cần mở rộng nếu dự án chuyển sang custom domain Supabase về sau.
  2. `infra/scripts/tsconfig.json:6` (`maintainability`): bật `"allowJs": true` để `validate-web-env.test.ts` nạp `validate-web-env.mjs`.

## 3. Đánh giá bán kính ảnh hưởng (`differential-review`) & Tuân thủ bảo mật

### Bán kính ảnh hưởng chính

- **Xác thực Web & CORS Edge (`frontend/src/adapters/auth/client.ts`, `backend/supabase/functions/_shared/http.ts`, `frontend/public/_headers`, `.github/workflows/web-deploy.yml`):** ảnh hưởng toàn bộ luồng đăng nhập Email, Tên đăng nhập và Google OAuth trên Web và Native.
- **Đồng bộ `exam_attempts` (`backend/supabase/migrations/20261127000100_exam_attempts_sync.sql`, `frontend/src/core/exam/engine.ts`, `frontend/src/adapters/supabase-sync/index.ts`):** ảnh hưởng dữ liệu thi thử nhiều thiết bị và outbox đồng bộ; trigger đơn điệu và xử lý xung đột `23514`/`23505` ngăn kẹt hàng đợi và ngăn ghi đè ngược phần đã nộp.
- **Lưu trữ cục bộ Dexie v4 (`frontend/src/adapters/local-store/db.ts`, `exams.ts`, `progress.ts`):** nâng lược đồ v3 lên v4 và mở rộng `purgeOwner` quét đủ 11 bảng theo `owner`.
- **Cập nhật ứng dụng Native (`mobile/scripts/patch-android-manifest.mjs`, `android-release.mjs`, `mobile/src-tauri/src/android_updater.rs`, `desktop/src-tauri/`):** ảnh hưởng chuỗi phát hành và cài đặt bản mới trên Windows và Android.

Qua rà soát diff, không có kiểm tra bảo mật nào bị gỡ bỏ, không phát sinh sink XSS (`dangerouslySetInnerHTML`, `innerHTML`, `eval`), và các khóa gây ô nhiễm prototype (`__proto__`, `constructor`, `prototype`) đều bị chặn ở SQL, `core/progress`, `core/exam` và `local-store`.

### Bảng tuân thủ `SEC-E7-01..06` và ca kiểm thử `SEC-T01..05`, `SEC-T08`

| Kiểm soát / Ca test | Trạng thái | Bằng chứng trong mã nguồn & kiểm thử |
| --- | --- | --- |
| `SEC-E7-01`, `SEC-T01`, `SEC-T02` (Web env, `client.ts`, `web-deploy.yml`) | Đạt (tự động) | `validate-web-env.mjs --production` chặn thiếu env, non-HTTPS và `service_role` JWT; `client.ts` tách `AuthErrorKind` (`email_not_confirmed`, `rate_limited`, `service_unavailable`, `network_offline`, `storage_blocked`) trong khi giữ nguyên `LOGIN_ERROR` chống dò tài khoản, chuẩn hóa `/tai-khoan/`, bỏ qua `flowId` rỗng và bọc `URL`/`JSON`/storage an toàn; `web-deploy.yml` ghim SHA 40 ký tự, thay wildcard `*.supabase.co` trong `dist/_headers` bằng origin thật và kiểm tra host trong bundle. |
| `SEC-E7-02`, `SEC-T03` (`_headers` & CSP) | Đạt | `frontend/public/_headers` đặt CSP `script-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()` và `Cache-Control: no-store` cho `/tai-khoan` và `/tai-khoan/*`. `theme-init.js` tách tệp ngoài (0 inline script). |
| `SEC-E7-03`, `SEC-T01` (Edge CORS & `sb_publishable_*`) | Đạt | `backend/supabase/functions/_shared/http.ts` bỏ `*`, kiểm tra khớp chính xác `ALLOWED_ORIGINS` + Tauri origins kèm `Vary: Origin`, trả `204` cho `OPTIONS`; `backend/supabase/config.toml` đặt `verify_jwt = false` cho `resolve-login` và `delete-account`; `functions.test.ts` kiểm chứng cả CORS allowlist và gọi `sb_publishable_*` không kèm user JWT (10/10 PASS). |
| `SEC-E7-04`, `SEC-T03` (PWA ngoại tuyến & biên Supabase) | Đạt | `frontend/vite.config.js` đặt `registerType: "prompt"`, `injectRegister: null`, `navigateFallback: "/index.html"`, `navigateFallbackDenylist: [/^\/packs\//]` và `NetworkOnly` cho `/^https:\/\/[^/]+\.supabase\.co\//i`. `PwaUpdatePrompt.tsx` trả `null` khi `isTauri()`. `pwa-offline.spec.ts` kiểm chứng 0 mục `supabase.co` trong Cache Storage và giữ `/tai-khoan/?code=abc` (1/1 PASS). |
| `SEC-E7-05`, `SEC-T04`, `SEC-T05` (`exam_attempts`, `purgeOwner`, `examSource`) | Đạt | `20261127000100_exam_attempts_sync.sql` cài đặt RLS + `has_confirmed_email()`, phân quyền theo cột (cấm ghi `server_updated_at`, cấm `DELETE`), partial unique index `in_progress`, trigger bất biến/đơn điệu, `valid_exam_answers` (`<= 65.536B`, chặn khóa prototype, giá trị `0..3`), `valid_exam_sections` (`<= 16.384B`) và `progress_lock`. `supabase test db --workdir backend` (`exam_attempts.test.sql` đủ 6 ca `SEC-T05` + `progress.test.sql`) đạt **78/78 PASS**; `progress.ts` `purgeOwner` xóa sạch 11 bảng theo `owner` (`SEC-T04` PASS trong Vitest & `JLPT_LOCAL_AUTH=1` E2E 3/3 PASS). `examSource.ts` có timeout 30 giây, trần 1 MB / 16 MB và mã lỗi `not-found`. |
| `SEC-E7-06`, `SEC-T08` (Cập nhật tại chỗ Android & Windows) | Đạt (mã nguồn + contract test; smoke máy thật chờ release) | `android-release.mjs` giữ tương thích 1 tham số `createMetadata(config)`, xuất `sha256` + `sizeBytes <= 62.914.560`, chặn APK debuggable/cleartext. `android_updater.rs` và `ApkInstallerPlugin.kt` tải cả metadata lẫn APK qua `openVerifiedHttpsConnection` (chỉ HTTPS, 4 host GitHub cố định, không `userInfo`), xác minh SHA-256 thời gian hằng, `vn.luyenjlpt.app`, `versionCode` tăng nghiêm ngặt và chứng chỉ ký khớp app đang chạy, lưu tại `cacheDir/updates/pending.apk` với `FileProvider` `exported="false"`, `usesCleartextTraffic="false"` và `network_security_config.xml` chỉ tin CA hệ thống. Windows giữ `requireSignedVersion: true`, chỉ thêm `process:allow-restart` và ghim `windows-2025`. |

### Kiểm tra ràng buộc sản phẩm & giao diện

- **Dexie v4 (`frontend/src/adapters/local-store/db.ts`):** khai báo khớp 100% lược đồ thống nhất cho `examAttempts`, `activeExamDrafts`, `srsCards`, `srsReviews`, `extensionPacks`, `userMnemonics`, `notebooks`, `notebookItems` cùng migration nâng cấp dữ liệu v3 lên v4.
- **Nội dung & UI (`AGENTS.md`, `DESIGN.md`):** N4 `1.1.0` bảo toàn toàn bộ ID từ `1.0.0` kèm kiểm định `verify-furigana.ts` trong `packs.ts`; `GrammarKeigoPage.tsx` gắn đủ `lang="ja"`; `/ngu-phap/$patternId` không thêm trắc nghiệm; `/tien-do` giữ thông báo `"Bạn chưa có tiến độ nào ở cấp độ này"` khi trống; `retryIds` giới hạn tối đa 50 ID hợp lệ; màn tổng kết `ExamRunnerPage` giữ 1 dấu `.hanko`; thanh điều hướng di động 5 tab `MOBILE_TABS` và chế độ tối Sumi đêm hoạt động đạt kiểm thử.

## 4. Kết quả kiểm chứng tự động (chạy tươi trên `e7ceefa` và trước sửa)

| Lệnh kiểm chứng | Exit | Kết quả thực tế |
| --- | ---: | --- |
| `pnpm install --frozen-lockfile` | `0` | `Lockfile is up to date` (5.6s). |
| `pnpm audit --prod --audit-level=high` | `0` | `No known vulnerabilities found` (0 lỗ hổng sau override `seroval >= 1.6.8`). |
| `pnpm packs:build` & `pnpm packs:verify` | `0` | Đóng gói và kiểm chứng N4 `1.1.0` + 9 đề thi thành công. |
| `pnpm packs:verify (Resolve-Path 'infra/packs/n4/1.0.0').Path` | `0` | Xác nhận tương thích 100% ID giữa `1.1.0` và `1.0.0` (chạy bằng đường dẫn tuyệt đối do pnpm đặt cwd tại `infra/scripts`). |
| `EXPERIMENTAL_LEVELS=1` (`pnpm packs:build` + `pnpm packs:verify`) | `0` | Đạt kiểm tra ở chế độ bật cấp độ thử nghiệm, sau đó khôi phục bản build mặc định. |
| `pnpm typecheck` | `0` | `frontend` và `infra/scripts` đạt (0 lỗi). |
| `pnpm check` | `0` | Biome kiểm tra `168` tệp `frontend` và `17` tệp `infra/scripts` (0 lỗi). |
| `pnpm test` | `0` | `infra/scripts`: `7` tệp / **114 passed**; `frontend`: `38` tệp / **348 passed**; tổng **462 passed, 0 failed**. |
| `pnpm --dir mobile test` | `0` | **11 passed, 0 failed** (trước `e7ceefa`). |
| `node --test tests/mobile/android-release.test.mjs` | `0` | **12 passed, 0 failed** (trên `e7ceefa`, bổ sung test `fetchUpdateMetadata`). |
| `node mobile/scripts/validate-scaffold.mjs --config-only` | `0` | `Mobile config contract verified.` |
| `node infra/scripts/src/validate-web-env.mjs` | `0` / `1` | Từ chối thiếu env, key sai và `http://` ở chế độ `--production`; chấp nhận HTTPS + `sb_publishable_*`. |
| `pnpm build` | `0` | Tạo `frontend/dist/_headers` (`674 bytes`), manifest/SW và bundle sản phẩm. Chunk 3D `DeskHeroCanvas-*.js` nặng `644.34 KB` raw, **`170.55 KB` (`0.167 MB`) gzip** (đạt ngưỡng `<= 3 MB`). |
| `pnpm e2e:web` | `0` | Playwright: **61 passed, 4 skipped** (1.6 phút; 4 ca bỏ qua cần `JLPT_LOCAL_AUTH=1`). |
| `pnpm e2e:web tests/web/pwa-offline.spec.ts` | `0` | **1 passed** (5.0 giây; SW hoạt động, 0 cache `supabase.co`, giữ `/tai-khoan/?code=abc`, mở offline `/` và `/tu-vung`). |
| `pnpm dlx deno@2.9.6 test --no-config --no-lock --node-modules-dir=none --allow-env backend/supabase/tests/functions.test.ts` | `0` | **10 passed, 0 failed** (1 giây). |
| `pnpm dlx supabase@3.2.0 --workdir backend test db` | `0` | `exam_attempts.test.sql` và `progress.test.sql`: **78/78 tests PASS** (`Files=2, Tests=78`). |
| `JLPT_LOCAL_AUTH=1 pnpm e2e:web accounts.local.spec.ts account-mail.local.spec.ts` | `0` | **3 passed** (8.9 giây; sau đó khôi phục `pnpm build` mặc định). |
| `cargo check --manifest-path desktop/src-tauri/Cargo.toml --locked` | `0` | Biên dịch kiểm tra `luyen-jlpt-desktop` thành công (16.91s; dùng `rc.exe` từ Windows Kits 10.0.26100.0). |
| `cargo check --manifest-path mobile/src-tauri/Cargo.toml --locked` | `0` | Biên dịch kiểm tra `luyen-jlpt-mobile` thành công (8.50s). |
| `cargo audit --file desktop/src-tauri/Cargo.lock` & `mobile/src-tauri/Cargo.lock` | `1` | **0 Critical, 0 High**; **1 Medium** (`RUSTSEC-2026-0594`, `cookie 0.18.2`, severity 6.5, bản vá `>=0.18.3`) + 7 cảnh báo cho phép (`chrono`, `proc-macro-error`, `zbus_names`, `zvariant`, `zvariant_derive`, `glib`, `pin-project-lite`). |
| `semgrep scan --config p/security-audit --quiet --metrics=off ...` | `0` | **0 findings** trên toàn bộ `frontend/src`, `backend/supabase/functions`, `desktop/src-tauri/src`, `mobile/src-tauri/src` và các tệp sửa trong `e7ceefa`. |

## 5. Các mục còn cần kiểm tra thủ công trước phát hành

Toàn bộ kiểm chứng tự động cục bộ (bao gồm Docker Supabase pgTAP, E2E xác thực 2 tài khoản, `cargo check` và `cargo audit` với 0 Critical/High) đã hoàn tất. Các hạng mục dưới đây cần môi trường production hoặc thiết bị vật lý thật nên vẫn giữ chưa đánh dấu (`- [ ]`) trong kế hoạch triển khai và cổng QA:

1. **Cảnh báo Medium trên crate Rust `cookie` (`cargo audit`):** `RUSTSEC-2026-0594` (mức `medium 6.5`, không chặn cổng 0 Critical/High) có thể xử lý gọn bằng `cargo update -p cookie` trong `desktop/src-tauri` và `mobile/src-tauri` khi cập nhật bản phát hành kế tiếp.
2. **Kiểm tra cấu hình và đăng nhập Web production (`FR-46` H1..H6):** Cần xác nhận trực tiếp trên URL deploy thật các bí mật Cloudflare Workers (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`), URL chuyển hướng `https://<host>/tai-khoan` trên Supabase Dashboard, bí mật `ALLOWED_ORIGINS` cùng lệnh deploy `--no-verify-jwt` cho `resolve-login`/`delete-account`, phản hồi HTTP `_headers`, và đăng nhập thật bằng Email, Tên đăng nhập, Google OAuth.
3. **Kiểm tra trên thiết bị vật lý (Windows, Android, iPhone):** Cần xác minh bản cài `.exe` có chữ ký số (`TAURI_SIGNING_PRIVATE_KEY`) nâng cấp tại chỗ kèm tiến độ tải và khởi động lại trên Windows; bản `.apk` ký bằng `ANDROID_KEYSTORE_BASE64` tải `android-latest.json` và APK qua GitHub Releases thực tế rồi nâng cấp qua `FileProvider` trên Android; và cài PWA mở lạnh khi tắt mạng trên iOS Safari.
4. **Nâng phiên bản Native trước khi gắn tag phát hành:** Cả `desktop/src-tauri/tauri.conf.json` và `mobile/src-tauri/tauri.conf.json` đang ở phiên bản `0.3.1`. Quy trình `.github/workflows/native.yml` yêu cầu tag `v<version>` lớn hơn bản phát hành gần nhất (`v0.3.1`), nên cần tăng phiên bản (ví dụ `0.4.0`) trước khi phát hành gói Windows và Android.
