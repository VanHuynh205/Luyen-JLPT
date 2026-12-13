# Kế hoạch Thực hiện Tối ưu Độ mượt (Web + App) & Chuyển đổi Giao diện Thuần 3D Cổng Torii (Pha 1: BMAD + Tickets)

- **Ngày lập:** 2026-12-10
- **Nguồn quyết định & Phản biện GPT 6.2 Astra High:** [2026-12-10-quyet-dinh-chot-toi-uu-muot-va-3d-torii.md](./2026-12-10-quyet-dinh-chot-toi-uu-muot-va-3d-torii.md) *(đã hoàn tất phản biện chéo Vòng 1 với GPT 6.2 Astra High và xác minh độc lập 12/12 điểm trên mã nguồn thật)*
- **Kế hoạch Coding chi tiết (Pha 2):** [2026-12-10-ke-hoach-coding-toi-uu-muot-va-3d-torii.md](./2026-12-10-ke-hoach-coding-toi-uu-muot-va-3d-torii.md)
- **Quy tắc bắt buộc đã ghi vào repo:** `AGENTS.md` (mục `## 3D Scene & Motion Mandatory Rules`)
- **Mục tiêu tổng thể:**
  1. **Tối ưu độ mượt cho cả Web và Tauri Desktop/Mobile App:** Triệt tiêu hoàn toàn độ trễ `7.5s–127s` ở mục Luyện đề (cả khi có đề `< 50 ms` từ cache lẫn khi chưa có đề `< 300 ms` / `0 ms` với `hasExams: false`), tách đồng hồ thi để 0 re-render câu hỏi mỗi giây, cắt entry bundle từ `1,204 KB` xuống `< 380 KB`, loại bỏ đọc/index `dict-javi-core` lúc khởi động, chuyển đồng bộ Supabase sang event-driven + nền `60s`, và giữ 100% font tiếng Việt/Nhật sắc nét không FOUT/CLS.
  2. **Chuyển đổi giao diện sang thuần 3D Hành lang 10 Cổng Torii & Hoa Anh Đào:** Dựng từ **Three.js + React Three Fiber (`@react-three/fiber`) + Drei (`@react-three/drei`) + Blender 5.3.1 MCP + Poly Haven (CC0)** theo chuẩn ảnh mẫu thực tế (Haru Sandō sáng sớm nắng xiên trái *komorebi* + chuyển đêm xanh đèn đá *tōrō* mượt tại Cổng 7 Luyện đề & Dark Mode Yozakura), chạy trên **1 WebGL2 Canvas bền bỉ duy nhất**, mục tiêu **60 FPS** trên Desktop & Mobile WebView.

---

## 1. Các Quyết định Đã Chốt & Ràng buộc Bắt buộc

| Hạng mục | Quyết định đã khóa | Ghi chú triển khai |
| --- | --- | --- |
| **Bộ công cụ 3D bắt buộc** | **Three.js (`^0.176.0`) + `@react-three/fiber` (`~9.1.2`) + `@react-three/drei` (`10.7.9`) + Blender 5.3.1 MCP + Poly Haven (CC0)** | Đã ghi thành quy tắc bắt buộc trong `AGENTS.md`. Tuyệt đối không thay mô hình Blender/Poly Haven bằng hình khối thô sơ khi dựng cảnh chính. |
| **Phong cách & Ảnh mẫu** | Concept A (**Haru Sandō** + viền gỗ Hinoki sáng) kết hợp ảnh mẫu Torii Kyoto chân thực | Đường đá xám Poly Haven (`stone_pavers` / `stone_tiles_02` / `rectangular_paving`), nắng sớm xiên trái tạo mảng sáng *komorebi*, lộ cành anh đào & khoảng trời xanh sáng, bóng tiếp đất dưới chân trụ và đèn đá. |
| **Sơ đồ 10 Cổng cố định** | `1:/` (`入口`) · `2:/tu-vung` (`語`) · `3:/kanji` (`漢`, +`/kanji/tra-cuu`) · `4:/ngu-phap` (`文`, +5 trang con) · `5:/doc-hieu` (`読`, +`$passageId`) · `6:/tu-doc` (`自`) · `7:/luyen-de` (`試`, +`$examId`) · `8:/so-tay` (`帳`) · `9:/tien-do` (`進`) · `10:/tai-khoan` & `/gioi-thieu` (`設`) | `/tra-nhanh` giữ nguyên 2D siêu nhẹ (0 WebGL). Thay hoàn toàn `DeskHeroStage` cũ bằng Cổng 1. Cho phép bấm Cổng 1 ở Home để đi vào `/tu-vung`. |
| **Động học Camera** | Trang chủ `y = 1.6m` ổn định; `\|Δ\| <= 2` đi xuyên lòng cổng (`1.2s` / `1.35s`, chân trời ngang); `\|Δ\| >= 3` chuyển mờ ngắn `~0.38s` + lướt `2m` cuối; bấm liên tiếp nối từ vị trí đang bay; trang con tiến nhẹ `1.5–1.6m` trong sân cổng; lật thẻ & chấm FSRS không lay camera/nút; `prefers-reduced-motion` nhảy thẳng + tắt cánh hoa | Mobile dọc `360px` có góc máy riêng: ưu tiên vòm cổng ở nửa trên, đọc trọn thẻ ở nửa dưới. |
| **Chuyển cảnh Đêm & Khóa thi** | Light Mode: Cổng 1–6 & 8–10 dùng cảnh sáng sớm; Cổng 7 (`/luyen-de` & `/luyen-de/$examId`) nội suy mượt sang **cảnh đêm xanh + đèn đá vàng** trên cùng 1 cảnh (0 chớp trắng/đen). Dark Mode (`Sumi đêm`): cả 10 cổng là đêm Yozakura. | Khi bắt đầu tính giờ thi: giữ camera đứng yên, dừng cánh hoa, nâng độ đục thẻ lên `~94%`, dừng vẽ liên tục (`frameloop="demand"`). |
| **Ngân sách tài sản 3D** | **`8–12 MB`** lưu offline cục bộ dưới `frontend/public/assets/3d/` (2K Poly Haven cho Desktop; **tách target build cho Mobile** cắt bỏ `stone-2k` để APK 3 ABI giữ an toàn dưới trần `60 MiB`; dùng codec **Meshopt / hình học tối ưu không tạo `blob:` worker** để tuân thủ tuyệt đối `worker-src 'self'`, 0 CDN) | Workbox loại `assets/3d/**` khỏi precache, dùng function matcher `sameOrigin && url.pathname.startsWith('/assets/3d/')` với `CacheFirst` (URL có version); cập nhật allowlist `verify-public-open.ts` cho cả `frontend/public` và `frontend/dist`. |
| **Hiệu năng & Chất lượng 4 mức** | `Tự động / Cao / Tiết kiệm pin / Nền tĩnh 2D` trong `/tai-khoan` + Drei `<PerformanceMonitor>`; Android cắt cây xa → cánh hoa → bóng động → DPR trước khi giảm cổng gần & mặt đá; bỏ `backdrop-blur-sm` trên Mobile WebView | Chữ Kanji, Furigana (`<ruby><rt>`), tiếng Việt, flashcard và nút bấm 100% HTML/CSS phẳng; gắn `print:hidden` cho `@media print`. |
| **Tải đề & Đồng bộ** | Offline-first SWR (`< 50 ms` từ Dexie) + cờ `hasExams?` trong `packs/index.json` + tắt retry `not-found` + timeout metadata `5s`; Supabase sync event-driven + nền `60s` (dừng khi tab ẩn) + `pull` song song concurrency `3` | Bảo toàn 100% ranh giới `public-open` vs `personal-study`, SHA-256, 21 route và `data-ocid`. |

---

## 2. Tổng quan Phân hệ & Danh sách 13 Ticket (`TK-01` .. `TK-13`)

### 2.1. Hai Phân hệ Song song
- **Phân hệ A — Tối ưu Độ mượt Web & App (`TK-01` .. `TK-06`):** Khắc phục triệt để độ trễ tải đề/pack, re-render đồng hồ thi, polling Supabase 10s, boot dictionary index, tách bundle và preload font.
- **Phân hệ B — Giao diện Thuần 3D Hành lang 10 Cổng Torii (`TK-07` .. `TK-13`):** Dựng tài nguyên Blender + Poly Haven, kiến trúc 10 cổng & camera rig, cảnh 3D R3F/Drei với ánh sáng Ngày/Đêm & `frameloop="demand"`, vỏ WebGL2 đơn nhất, hệ thẻ Washi/Hinoki phẳng, tối ưu Android 60 FPS và kiểm chứng E2E + ảnh/video/FPS.

### 2.2. Bảng tổng hợp 13 Ticket

| Mã | Phân hệ | Tiêu đề ngắn | Wave | Blocked by | Bộ Skill bắt buộc | Mục tiêu đo lường chính |
| :---: | :---: | :--- | :---: | :---: | :--- | :--- |
| `TK-01` | A | Offline-first SWR Luyện đề, cờ `hasExams?` (sinh sau `buildExams`), tắt retry `not-found` & deadline chung `5s` | Wave 1 | Không | `diagnosing-bugs`, `tdd`, `ponytail`, `verification-before-completion` | `/luyen-de` có cache `< 50 ms`; không có đề `< 300 ms` (`0 ms` với `hasExams: false` gắn theo nguồn/profile/version, 0 retry); deadline tổng `5s` cho lượt đọc metadata |
| `TK-02` | A | Tối ưu Pack startup, tách trạng thái `pending` vs `guest`, giữ checksum khi đọc đĩa & công bố atomic khi đổi cấp | Wave 1 | Không | `safe-refactor`, `tdd`, `ponytail`, `verification-before-completion` | 0 ghi nhầm tiến độ vào guest/cấp cũ; giữ nguyên bảo đảm checksum `packSource.test.ts:261` khi đọc Dexie (chỉ bỏ hash lặp trên RAM snapshot); 1 lần `readIndex`; tải 9 bảng song song `Promise.all` |
| `TK-03` | A | Tách `ExamTimerBar`, `React.memo(ExamQuestionCard)`, `RubyText` `useMemo` & đồng bộ cache nháp + ghim SHA đề đang thi | Wave 1 | `TK-01` | `diagnosing-bugs`, `safe-refactor`, `tdd`, `verification-before-completion` | 0 re-render câu hỏi mỗi giây; mở lại đề `< 50 ms` không mất nháp/attempt đang dở (`staleTime` dài chỉ cho nội dung đề, ghim SHA đến khi nộp xong); pass `exam-practice.spec.ts` trên `personal-study` |
| `TK-04` | A | Đồng bộ Supabase event-driven + cờ `dirtyAfterPush` + nền `60s` + `pull` song song batch `3` | Wave 1 | Không | `safe-refactor`, `tdd`, `ponytail`, `verification-before-completion` | `0 request` khi `document.hidden`; mutation trong lúc pull chạy nối tiếp ngay (không chờ `60s`); `pull` 10 bảng concurrency `3` phân trang tuần tự từng `kind` + thông báo trang đã commit trước khi abort |
| `TK-05` | A | Cache chia sẻ theo `backend + version:sha256` cho Extension Packs & lazy `GlobalSearchDialog` | Wave 2 | `TK-02` | `safe-refactor`, `tdd`, `ponytail`, `verification-before-completion` | 0 lần đọc/parse/index `dict-javi-core` lúc boot khi dialog đóng; tách rõ khóa `dexie` vs `native-fs` & trạng thái chưa cài; hủy kết quả cũ nếu có mutation trong lúc chờ |
| `TK-06` | A | Route `React.lazy`, tách vendor chunk, Workbox function matcher (pathname) & Font Preload | Wave 2 | `TK-02` | `safe-refactor`, `ponytail`, `verification-before-completion` | Entry JS `< 380 KB` + đo tổng JS lạnh `/tra-nhanh`; Workbox dùng `sameOrigin && url.pathname` (không regex `^\/`), trần precache thực tế `3 MiB/file`; preload 2 font WOFF2 + `size-adjust`; sửa `MINCHO_FONT_FAMILY` |
| `TK-07` | B | Tài nguyên 3D Blender 5.3.1 + Poly Haven (CC0), cài `@react-three/drei@10.7.9`, allowlist `verify-public-open.ts`, tách `dist` Mobile & CSP | Wave 1 | Không *(phối hợp `vite.config.js` với `TK-06`)* | `threejs-asset-pipeline`, `threejs-loaders`, `threejs-materials`, `threejs-lighting`, `ponytail` | `assets/3d/` cục bộ `8–12 MB` (Desktop 2K), **Mobile target build cắt `stone-2k`** giữ APK 3 ABI `< 60 MiB`; codec Meshopt/không `blob:` worker (tuân thủ `worker-src 'self'`); allowlist `verify-public-open.ts` xanh sau `pnpm build` |
| `TK-08` | B | Bản đồ 10 cổng cố định, Động học Camera (`1.2s` / mờ `0.38s`) & Hệ chất lượng 4 mức (`jlpt:corridorQuality`) | Wave 2 | `TK-07` | `threejs-fundamentals`, `threejs-animation`, `tdd`, `ponytail` | 21 route ánh xạ sạch vào 10 cổng (`/tra-nhanh` = `null`), `y = 1.6m`, `\|Δ\|<=2` xuyên cổng, `\|Δ\|>=3` chuyển mờ ngắn, nối mượt bấm liên tiếp, profile `360px`; giữ nguyên `jlpt:motionPreference` & `"Thiết bị đang dùng ảnh tĩnh"` |
| `TK-09` | B | Cảnh 3D Hành lang Torii (10 cổng hoạt động + 3 cổng nối chân trời), bóng chân trụ bake trong `.glb`, 1 `<Environment>` quản lý Ngày ↔ Đêm & `demand` | Wave 2 | `TK-07`, `TK-08` | `threejs-react-three-fiber`, `threejs-impl-drei`, `r3f-best-practices`, `threejs-materials`, `threejs-lighting`, `threejs-performance` | `<= 28` draw calls (Desktop) / `<= 16` (Mobile), bóng tiếp đất sắc nét ở cả 10 cổng (bake trực tiếp vào asset, không kéo `ContactShadows` 140m), 1 bộ quản lý Environment + giải phóng PMREM cũ, `invalidate()` chuẩn với GSAP & dừng ngay khi khóa thi |
| `TK-10` | B | Vỏ WebGL2 đơn nhất bền bỉ `<ToriiCorridorStage>` gắn tại `main.tsx` (ngoài `AuthProvider` + `ContentProvider` + `AccountProgress`) | Wave 3 | `TK-02`, `TK-08`, `TK-09` | `threejs-react-three-fiber`, `r3f-best-practices`, `safe-refactor`, `tdd` | Đúng 1 WebGL2 context duy nhất qua `guest → A → B → guest` & xác nhận email (giữ nguyên cách ly tài khoản ở `AccountProgress`); `/tra-nhanh` = 0 canvas; gỡ `DeskHeroStage`; chạm Cổng 1 ở Home; lật thẻ không lay camera |
| `TK-11` | B | Bề mặt Washi + gỗ Hinoki phẳng (232 vị trí token), `PageTransition` chiều sâu & dọn Lenis | Wave 3 | `TK-10` | `impeccable`, `ponytail`, `safe-refactor`, `tdd` | 100% chữ Việt/Kanji/Furigana HTML/CSS phẳng; 0 `backdrop-blur-sm` trên Mobile WebView; thẻ đề thi `~94%` khi khóa thi; `print:hidden` sạch; `scrollWidth <= 360` |
| `TK-12` | B | Bộ giám sát 60 FPS thích ứng (Drei `<PerformanceMonitor>`) & tối ưu Android WebView | Wave 3 | `TK-09`, `TK-10` | `threejs-performance`, `r3f-best-practices`, `threejs-impl-drei`, `tdd` | Cắt giảm ưu tiên Android (`farTrees -> petals -> dynamicShadows -> dpr -> static2d`) giữ nguyên cổng gần + mặt đá + bóng tiếp đất; APK `< 60 MiB` |
| `TK-13` | A+B | Kiểm chứng toàn diện E2E, Walkthrough 3D, Ảnh Desktop/`360px`, Video & Báo cáo 60 FPS | Wave 4 | `TK-01` .. `TK-12` | `diagnosing-bugs`, `tdd`, `e2e`, `web-perf`, `verification-before-completion` | 100% unit + typecheck + `packs:verify` + `e2e:web` xanh; walkthrough đủ luồng + rapid click; đủ ảnh Desktop + `360px`, video ngắn & báo cáo FPS minh bạch |

---

## 3. Sơ đồ Phụ thuộc (Dependency Graph)

```mermaid
flowchart LR
  subgraph W1["Wave 1: Nen tang Hieu nang & Tai san 3D"]
    TK01["TK-01: SWR Exam & hasExams"]
    TK02["TK-02: Pack SWR & Bo key owner"]
    TK03["TK-03: ExamTimerBar & Memo"]
    TK04["TK-04: Supabase Event Sync"]
    TK07["TK-07: Blender + Poly Haven + Drei"]
  end

  subgraph W2["Wave 2: Cache, Bundle & Loi Canh 3D"]
    TK05["TK-05: Shared Extension Cache"]
    TK06["TK-06: Lazy Routes, Workbox & Fonts"]
    TK08["TK-08: 10 Gates, CameraRig & 4 Tiers"]
    TK09["TK-09: ToriiCorridorScene & Day/Night"]
  end

  subgraph W3["Wave 3: Tich hop Shell 3D, UI Washi & 60 FPS"]
    TK10["TK-10: Persistent ToriiCorridorStage"]
    TK11["TK-11: Washi/Hinoki UI & Depth Transition"]
    TK12["TK-12: PerformanceMonitor & Android Budget"]
  end

  subgraph W4["Wave 4: E2E, Anh/Video & Bao cao 60 FPS"]
    TK13["TK-13: Walkthrough, E2E & 60 FPS Gate"]
  end

  TK01 --> TK03
  TK02 --> TK05
  TK02 --> TK06
  TK07 --> TK08
  TK07 --> TK09
  TK08 --> TK09
  TK02 --> TK10
  TK08 --> TK10
  TK09 --> TK10
  TK10 --> TK11
  TK09 --> TK12
  TK10 --> TK12
  TK03 --> TK13
  TK04 --> TK13
  TK05 --> TK13
  TK06 --> TK13
  TK11 --> TK13
  TK12 --> TK13
```

---

## 4. Lộ trình Thực thi Theo 4 Đợt (Wave 1 → Wave 4) & Cảnh báo Tệp Giao thoa

### 4.1. Chiến lược chạy song song bằng `/swarm` + `/boost`
- **Wave 1 (5 luồng song song, không đụng tệp):** `TK-01`, `TK-02`, `TK-04`, `TK-07` chạy song song ngay từ đầu; `TK-03` khởi chạy ngay khi `TK-01` chốt interface `useExams.ts`.
- **Wave 2 (4 luồng song song):** `TK-05` & `TK-06` (nhánh hiệu năng) chạy song song với `TK-08` → `TK-09` (nhánh 3D).
- **Wave 3 (Tích hợp tuần tự có kiểm soát):** `TK-10` land trước (gắn 1 `<ToriiCorridorStage>` và gỡ `DeskHeroStage`), sau đó `TK-11` (UI/CSS/Layout) và `TK-12` (Telemetry/PerformanceMonitor) chạy song song.
- **Wave 4 (Cổng nghiệm thu cuối):** `TK-13` chạy trọn bộ E2E, chụp ảnh Desktop & `360px`, quay video chuyển cổng, đo FPS thực tế và đối chiếu mọi ràng buộc `AGENTS.md`.

### 4.2. Danh sách tệp giao thoa bắt buộc phối hợp tuần tự (tránh xung đột merge)

| Tệp giao thoa | Các Ticket chạm | Quy tắc thứ tự an toàn |
| --- | --- | --- |
| `frontend/vite.config.js` | `TK-06`, `TK-07` | `TK-07` chốt rule `globIgnores: ["assets/3d/**"]` + `CacheFirst` và `three-vendor`; `TK-06` gộp `manualChunks` + `StaleWhileRevalidate` cho packs/exams trên cùng nhánh sau khi `TK-07` xong (hoặc giao 1 chủ sở hữu `vite.config.js`). |
| `frontend/src/App.tsx` | `TK-06`, `TK-10` | `TK-06` chuyển route sang `React.lazy` trước; `TK-10` gắn `<ToriiCorridorStage>` tại `RootShell` ngay sau đó. |
| `frontend/src/components/Layout.tsx` | `TK-01`, `TK-02`, `TK-11` | `TK-02` giữ `<Outlet />` khi `isRefreshing`, `TK-01` thêm hover prefetch `/luyen-de`, `TK-11` hoàn thiện lớp trong suốt + bỏ `backdrop-blur-sm` trên Mobile. |
| `frontend/src/hooks/useContent.tsx` | `TK-02`, `TK-04` | `TK-02` gỡ `key={owner}` + expose `hasExamsByLevel` + `isRefreshing` trước; `TK-04` tối ưu chu kỳ `syncLevelPreference` `60s` trên cùng file ngay sau đó. |
| `frontend/src/scene/tokens.ts` | `TK-06`, `TK-09` | `TK-06` sửa `MINCHO_FONT_FAMILY` thêm `Noto Serif JP / CJK JP`; `TK-09` mở rộng bảng màu Haru Sandō & Yozakura. |
| `frontend/src/pages/HomePage.tsx` | `TK-01`, `TK-10`, `TK-11` | `TK-10` gỡ `DeskHeroStage` + thêm vùng chạm Cổng 1; `TK-11` căn bố cục thoáng trên/thẻ Washi dưới; `TK-01` nối idle prefetch nhẹ. |

---

## 5. Cổng Nghiệm thu (Quality Gates) & Tiêu chí Dừng

Không được đánh dấu hoàn tất cho tới khi toàn bộ các cổng sau chạy tươi và đạt `PASS`:

1. **Cổng Hiệu năng & Dữ liệu:**
   - `/luyen-de` (có cache Dexie): `< 50 ms`; cấp không có đề (N3): `< 300 ms` (`0 ms` khi đọc `hasExams: false`), `0` retry `not-found`.
   - `ExamRunnerPage`: `0` lần re-render `ExamQuestionCard` khi đồng hồ chạy 5 giây; pass `tests/web/exam-practice.spec.ts` (`page.clock`).
   - `frontend/dist/assets/index-*.js` `< 380 KB` uncompressed; `0` lượt đọc `dict-javi-core` lúc boot khi `GlobalSearchDialog` đóng.
   - `0` request đồng bộ Supabase khi `document.visibilityState === "hidden"`.
2. **Cổng 3D, Vật liệu & Đa nền tảng:**
   - Đủ bộ công cụ bắt buộc **Three.js + R3F + Drei `10.7.9` + Blender 5.3.1 MCP + Poly Haven (CC0)**; `verify-3d-assets.mjs` xanh (`assets/3d/` `<= 12 MB`, 0 CDN URL).
   - Duy nhất **1 WebGL2 context** xuyên suốt đổi route/đăng nhập/đổi level; `/tra-nhanh` = `0` canvas.
   - Chuyển Cổng 1 → 2 (`1.2s` xuyên cổng), Cổng 2 → 7 (chuyển mờ ngắn `0.38s` + lướt `2m` + nội suy cảnh đêm đèn đá 0 chớp), bấm liên tiếp 2 cổng không giật lùi, lật flashcard không lay camera/nút, `frameloop="demand"` đưa idle frames về `0`.
   - Desktop `<= 28` draw calls, Mobile/Eco `<= 16` draw calls; không `backdrop-filter: blur` trên Mobile WebView; `frontend/dist` giữ biên độ an toàn cho Android APK `< 60 MiB`.
3. **Cổng Chữ, In ấn, Bảo mật & E2E:**
   - Chữ Việt (`PlusJakartaSans` 134/134 glyph) & Kanji/Furigana (`<ruby><rt>`) 100% HTML/CSS phẳng sắc nét; `@media print` ẩn `.torii-stage-root`; `<= 1 .hanko`/view; `scrollWidth <= 360` trên Mobile.
   - `pnpm typecheck`, `pnpm --filter @luyen/frontend test`, `pnpm packs:build`, `pnpm packs:verify`, `pnpm build`, **`pnpm packs:gate:public-open` (chạy SAU `pnpm build` như CI)**, `pnpm e2e:web` (kèm lần chạy riêng `personal-study` cục bộ cho `exam-practice.spec.ts` để xác minh không bị skip) đều trả mã thoát `0`.
   - Có đủ ảnh chụp Desktop (`1280×800`) + Mobile (`360×800`), video ngắn chuyển cổng, và báo cáo 60 FPS ghi rõ thiết bị đã đo (minh bạch trạng thái Android thật nếu chưa kết nối thiết bị vật lý).
