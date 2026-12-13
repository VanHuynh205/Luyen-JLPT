# Quyết định Chốt & Biên bản Phản biện Chéo: Tối ưu Độ mượt (Web + App) & Giao diện Thuần 3D Cổng Torii (Đồng thuận Gemini × GPT 6.2 Astra High)

- **Ngày chốt:** 2026-12-10
- **Tài liệu liên quan:**
  - Kế hoạch thực hiện Pha 1 (BMAD + 13 Tickets): [2026-12-10-ke-hoach-thuc-hien-toi-uu-muot-va-3d-torii.md](./2026-12-10-ke-hoach-thuc-hien-toi-uu-muot-va-3d-torii.md)
  - Kế hoạch Coding chi tiết Pha 2 (Superpowers `writing-plans`): [2026-12-10-ke-hoach-coding-toi-uu-muot-va-3d-torii.md](./2026-12-10-ke-hoach-coding-toi-uu-muot-va-3d-torii.md)
  - Quy tắc bắt buộc dự án: `AGENTS.md` (mục `## 3D Scene & Motion Mandatory Rules`)
- **Quy trình thẩm định:** Khảo sát song song Đợt 1 (`/swarm` 4 nhánh + `/boost` `DeepInvestigator` + `graphify`) → Dựng 3 ảnh vẽ phác thảo + bản xem trước tương tác & người dùng chốt 100% lựa chọn → Lập kế hoạch Pha 1 & Pha 2 Đợt 2 → Phản biện chéo Đợt 3 với **GPT 6.2 Astra High** (`codex exec`, `model="gpt-6.2-astra"`, `reasoning_effort="high"`, `--sandbox read-only`, không dùng Fast) → Xác minh độc lập lại 12/12 phát hiện trực tiếp trên mã nguồn thật → Cập nhật dứt điểm vào 2 tài liệu kế hoạch & `AGENTS.md`.
- **Trạng thái:** **Đã chốt hoàn toàn kế hoạch & quy tắc (chưa sửa bất kỳ mã nguồn ứng dụng nào).**

---

## 1. Bảng Quyết định Đã Khóa từ Người dùng

| Nhóm | Hạng mục | Lựa chọn chốt |
| --- | --- | --- |
| **3D & UI** | Phong cách bố cục & ảnh chuẩn | **Câu 1 = A**: Concept A (**Haru Sandō** + viền gỗ Hinoki nhẹ) khớp ảnh mẫu thực tế Kyoto Torii |
| **3D & UI** | Số lượng & sơ đồ cổng Torii | **Câu 2 = A**: **10 cổng cố định không trùng lặp** (`/` → `/tu-vung` → `/kanji` → `/ngu-phap` → `/doc-hieu` → `/tu-doc` → `/luyen-de` → `/so-tay` → `/tien-do` → `/tai-khoan` & `/gioi-thieu`); `/tra-nhanh` giữ 2D |
| **3D & UI** | Hành vi trang con & khóa thi | **Câu 3 = A**: Đứng tại cổng cha + tiến nhẹ 1.5–1.6m vào sân cổng; khi khóa thi tăng độ đục thẻ `~94%`, dừng cánh hoa, đứng yên camera |
| **3D & UI** | Cảnh Đêm Yozakura & Cổng 7 | **Câu 4 = A + Mục 2 = A**: Light Mode Cổng 1–6 & 8–10 dùng cảnh sáng sớm; vào Cổng 7 (`/luyen-de` & `/luyen-de/$examId`) nội suy mượt sang cảnh đêm xanh + đèn đá vàng trên cùng 1 cảnh (0 chớp trắng/đen); Dark Mode áp dụng đêm Yozakura cho cả 10 cổng |
| **3D & UI** | Thay `DeskHeroStage` & chạm Cổng 1 | **Câu 5 = A**: Thay hoàn toàn `DeskHeroStage` bằng 1 WebGL2 Canvas bền bỉ duy nhất + cho phép bấm Cổng 1 trên Home bước vào `/tu-vung` |
| **3D & UI** | Chất lượng 4 mức & Mobile blur | **Câu 6 = A**: 4 mức (`Tự động / Cao / Tiết kiệm pin / Tĩnh 2D`) + bỏ `backdrop-blur-sm` trên Mobile WebView |
| **3D & UI** | Động học Camera tiến/lùi & nhảy xa | **Mục 3 = A**: `\|Δ\| <= 2` đi xuyên cổng `1.2s`/`1.35s` (chân trời ngang, `y = 1.6m` ở Home); `\|Δ\| >= 3` chuyển mờ ngắn `0.38s` + lướt `2m`; bấm liên tiếp nối từ vị trí đang bay; lật flashcard không lay camera/nút; `prefers-reduced-motion` nhảy thẳng + tắt cánh hoa |
| **3D & UI** | Ngân sách tài sản 3D | **Mục 4 = B**: Chấp nhận gói **`8–12 MB`** (2K Poly Haven cho Desktop, tách target build Mobile cắt `stone-2k` để APK 3 ABI `< 60 MiB`, 0 CDN) |
| **3D & UI** | Global skill Drei & Quy tắc bắt buộc | **Mục 1 = A + Mục 5 = A**: Đã cài `threejs-impl-drei` & `r3f-best-practices` vào `~/.agents/skills/`; đã ghi quy tắc bắt buộc (**Three.js + R3F + Drei + Blender MCP + Poly Haven**) vào `AGENTS.md` |
| **Hiệu năng** | Chiến lược tải đề & gói học | **Câu 7 = A**: Offline-first SWR (`< 50 ms` từ Dexie) + cờ `hasExams?` trong `packs/index.json` + tắt retry `not-found` + deadline chung `5s` + idle/hover prefetch |
| **Hiệu năng** | Tần suất đồng bộ Supabase | **Câu 8 = A**: Event-driven + nền `60s` (0 request khi tab ẩn) + `pull` song song concurrency `3` |

---

## 2. Kết quả Phản biện Chéo & Xác minh Độc lập với GPT 6.2 Astra High

Mọi phát hiện của GPT 6.2 Astra High đều đã được **kiểm chứng trực tiếp trên mã nguồn thật** trước khi đưa vào kế hoạch (không tin mù quáng; giữ nguyên quyền quyết định thẩm mỹ 3D đã chốt với người dùng):

| # | Mức độ | Phát hiện của GPT 6.2 Astra High | Bằng chứng xác minh độc lập trên mã nguồn | Quyết định cập nhật vào Kế hoạch |
| :---: | :---: | :--- | :--- | :--- |
| 1 | **High** | `AccountProgress.tsx:45-46` cũng bọc `<App />` trong `<OwnerProgress key={`${owner}:${confirmed}`}>`; gắn `<ToriiCorridorStage>` trong `App.tsx` vẫn bị remount khi đăng nhập/xác nhận email | **Đúng 100%** (`main.tsx:23-26`, `AccountProgress.tsx:45-46`, đã kiểm bởi `perf-render-auditor` #21) | **Tiếp thu:** Gắn `<ToriiCorridorStage />` tại `main.tsx` ngang hàng `<AuthProvider>` (kết nối qua `corridorRouteStore`), giữ nguyên cách ly tài khoản ở `AccountProgress` & cập nhật `AGENTS.md`. |
| 2 | **High** | Non-blocking `AuthProvider` trả `session ?? null` có thể khiến `VocabularyPage`/`useSrs` ghi nhầm tiến độ vào `GUEST_OWNER`, hoặc thẻ cấp cũ ghi SRS sang cấp mới khi đổi level | **Đúng 100%** (`session.tsx:132`, `useContent.tsx:197`, `VocabularyPage.tsx:74`) | **Tiếp thu:** Tách trạng thái `pending` khỏi `guest` (chỉ mở thao tác ghi tiến độ theo owner khi session đã resolve) và công bố atomic `{ level, pack, profile, hasExams }` khi đổi cấp. |
| 3 | **High** | Bỏ checksum khi đọc Dexie làm hỏng test phát hiện dữ liệu từ vựng bị sửa sau cài đặt | **Đúng 100%** (`packSource.test.ts:261-279` cố tình sửa `meaning` mà giữ nguyên `checksum`) | **Tiếp thu:** Giữ nguyên kiểm schema + checksum khi đọc mới từ Dexie (gộp lượt song song); chỉ bỏ hash lặp trên snapshot RAM đã xác minh. |
| 4 | **High** | Bỏ `!isFetchedAfterMount` kèm `staleTime: 60_000` có thể làm `ExamRunnerPage` khởi tạo state từ `draft=null` cũ và mất lượt thi đang dở | **Đúng 100%** (`ExamRunnerPage.tsx:475` chỉ hydrate state 1 lần từ `initialDraft`) | **Tiếp thu:** Không dùng `staleTime: 60_000` cho query nháp/attempt (luôn đọc snapshot Dexie tươi hoặc cập nhật cache sau mọi lần ghi/xóa nháp); chỉ áp TTL dài cho nội dung đề và ghim `sha256` đề đang thi đến khi nộp xong. |
| 5 | **Medium** | `packs.ts:501` so `isDeepStrictEqual` toàn bộ `index.json` và gọi `writeIndex` trước `buildExams`; `verify-public-open.ts` chưa bác `hasExams: true` | **Đúng 100%** (`packs.ts:426, 490, 501`, `packs.test.ts:167`, `verify-public-open.ts:1073`) | **Tiếp thu:** Sinh `hasExams` sau `buildExams` từ đầu ra đề thực tế (gồm cả nhánh `allowPartial`), bác `hasExams: true` ở `public-open`, gắn hint native với nguồn/profile/version đang hoạt động. |
| 6 | **Medium** | Mutation đến giữa lúc `pull` có thể chờ 60s vì `syncNow()` trả về promise đang chạy đã qua bước `push` | **Đúng 100%** (`core/sync/index.ts:215-225`) | **Tiếp thu:** Thêm cờ `dirtyAfterPush` để chạy nối tiếp sau pull; trong 3 worker pull giữ phân trang tuần tự từng `kind`, kiểm visibility trước mỗi request và vẫn gọi `onChange()` cho các trang đã commit trước khi abort. |
| 7 | **Medium** | `extensionCache` thiếu khóa theo backend (`dexie` vs `native-fs`) và trạng thái chưa cài từ điển; cần hủy kết quả đọc cũ nếu mutation xảy ra trong lúc chờ | **Đúng 100%** (`QuickLookupPage.tsx:106`, `useGlobalSearch.ts:59-62`) | **Tiếp thu:** Khóa cache theo `backend + packVersion/installed`, chặn cả `buildUnifiedSearchIndex` khi `GlobalSearchDialog` đóng, bỏ kết quả đọc quá hạn sau mutation. |
| 8 | **High** | `verify-public-open.ts:149, 826` hiện bác toàn bộ `assets/3d/**`; Pha 2 đang đặt `packs:gate:public-open` trước `pnpm build` | **Đúng 100%** (`verify-public-open.ts:149, 826`, `ci.yml:46`, đã kiểm bởi `perf-render-auditor` #21) | **Tiếp thu:** Thêm allowlist manifest nghiêm ngặt cho `assets/3d/**` ở cả `frontend/public` và `frontend/dist`, đặt `pnpm packs:gate:public-open` chạy **SAU** `pnpm build`. |
| 9 | **High** | Workbox `RegExpRoute` khớp trên `url.href` (có scheme `https://`), nên `^\/assets\/3d\/` sẽ không khớp; trần precache thực tế là `3 MiB/file` | **Đúng 100%** (`vite.config.js:165` = `3 * 1024 * 1024`; chuẩn Workbox `RegExpRoute`) | **Tiếp thu:** Dùng function matcher `({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith(...)`, version hóa URL asset `CacheFirst`, khóa tài liệu đề theo SHA và kiểm chứng trong `pwa-offline.spec.ts`. |
| 10 | **High** | Desktop & Mobile dùng chung `../../frontend/dist` trong khi APK 3 ABI baseline đã `53.15 MiB / 60 MiB` (`native.yml:251`), nên Mobile sẽ bị đóng gói nhầm cả tầng `stone-2k` | **Đúng 100%** (`desktop/src-tauri/tauri.conf.json:8`, `mobile/src-tauri/tauri.conf.json:7`, `native.yml:251-256`) | **Tiếp thu:** Tách target build cho Mobile (loại `stone-2k` trước bước Tauri Mobile), kiểm inventory mobile không chứa `stone-2k` và đo APK release 3 ABI thật `< 60 MiB`. |
| 11 | **High** | `DRACOLoader` mặc định tạo `Blob` Web Worker bị chặn bởi `worker-src 'self'` trên cả Web, Desktop và Mobile | **Đúng 100%** (`tauri.conf.json:37,13`, `_headers:2`) | **Tiếp thu:** Không dùng Draco worker; xuất `.glb` từ Blender bằng **Meshopt** (hoặc hình học LOD gọn) không tạo `blob:` worker, nghiệm thu mở `.glb` nén thật offline dưới CSP release. |
| 12 | **Medium** | (a) 2 `<Environment>` đè `scene.environment`; (b) `<ContactShadows frames={1}/>` trên 140m chỉ đạt ~55cm/texel; (c) cần `invalidate()` chuẩn với GSAP & chỉ đo frame hoạt động; (d) lưu ý 13 cổng vs 10 cổng | **Đúng (a, b, c); Làm rõ (d):** 10 cổng hoạt động từ `TORII_GATES` + 3 cổng trang trí nối chân trời phía sau Cổng 10 để không bị cụt cảnh | **Tiếp thu (a, b, c) & Làm rõ (d):** Dùng 1 bộ quản lý `<Environment>` + `.dispose()` PMREM cũ; bake bóng tiếp đất sắc nét trực tiếp vào chân trụ & đèn đá trong `.glb`; tách rõ trong test `activeGates === 10` và `totalVisualInstances === 13`; chỉ nạp active frames vào `<PerformanceMonitor>`. |

*(Ghi chú tham khảo từ Astra: Lockfile đang resolve `React 19.1.5`, `R3F 9.1.4`, `Three 0.176.0` — khớp sạch peer của `@react-three/drei@10.7.9`. Khi bước sang giai đoạn code, nên chạy 1 smoke test native sớm với 1 `.glb` nén + 1 `.hdr` + chuyển ngày/đêm trước khi dựng đủ cả hành lang.)*
