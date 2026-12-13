# Kế hoạch Coding Chi tiết: Tối ưu Độ mượt (Web + App) & Giao diện Thuần 3D Hành lang 10 Cổng Torii (Pha 2: `writing-plans`)

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` (recommended) or `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

- **Goal:** Triển khai trọn vẹn 13 Task (`Task 1` .. `Task 13`, ánh xạ 1-1 với `TK-01` .. `TK-13`) để (a) triệt tiêu hoàn toàn độ trễ tải đề luyện thi (`< 50 ms` có cache, `< 300 ms`/`0 ms` không có đề), re-render đồng hồ thi, polling Supabase 10s, boot dictionary index và bundle 1.2 MB trên cả Web lẫn Tauri Desktop/Mobile; và (b) dựng giao diện thuần 3D Hành lang 10 Cổng Torii & Hoa Anh Đào chân thực bằng **Three.js + React Three Fiber + Drei + Blender 5.3.1 MCP + Poly Haven (CC0)** chạy mượt mục tiêu 60 FPS trên 1 WebGL2 Canvas bền bỉ duy nhất.
- **Architecture:** Monorepo pnpm (`frontend/` React 19 + TypeScript 7 + Vite 8 + TanStack Router/Query + Dexie 4 + Three.js `0.176` + R3F `9.1` + Drei `10.7.9`; `infra/scripts/` TypeScript build/verify pipelines; `desktop/` & `mobile/` Tauri 2). Lớp dữ liệu chuyển sang Offline-first SWR kèm cache chia sẻ theo `version:sha256` và đồng bộ sự kiện; lớp hiển thị gắn duy nhất `<ToriiCorridorStage>` bên ngoài ranh giới remount của `OwnerContentProvider` (loại trừ `/tra-nhanh`), giữ toàn bộ nội dung học (Kanji, Furigana, tiếng Việt, flashcard, nút bấm) ở lớp HTML/CSS phẳng phía trên `z-10`.
- **Tech Stack:** TypeScript 7.0.2, React `~19.1.0`, Vite `^8.3.4`, `vite-plugin-pwa`, TanStack Router `~1.131.8`, TanStack Query `^5.24.0`, Dexie `4.4.7`, Supabase JS `2.119.2`, `three@^0.176.0`, `@react-three/fiber@~9.1.2`, `@react-three/drei@10.7.9`, `gsap@^3.15.1`, Blender 5.3.1 MCP, Poly Haven (CC0), Vitest, Playwright.
- **Spec:**
  - Kế hoạch thực hiện Pha 1 (BMAD + Tickets): [2026-12-10-ke-hoach-thuc-hien-toi-uu-muot-va-3d-torii.md](./2026-12-10-ke-hoach-thuc-hien-toi-uu-muot-va-3d-torii.md)
  - Quyết định chốt & Biên bản phản biện GPT 6.2 Astra High: [2026-12-10-quyet-dinh-chot-toi-uu-muot-va-3d-torii.md](./2026-12-10-quyet-dinh-chot-toi-uu-muot-va-3d-torii.md)
  - Quy tắc bắt buộc dự án: `AGENTS.md`

## Global Constraints

1. **Chuỗi công cụ 3D bắt buộc (`AGENTS.md`):** Mọi tác vụ dựng hình, vật liệu, ánh sáng, cảnh và chuyển động 3D bắt buộc dùng **Three.js + `@react-three/fiber` + `@react-three/drei` + Blender MCP + Poly Haven (CC0)** và đọc đúng bộ skill (`threejs-fundamentals`, `threejs-react-three-fiber`, `threejs-impl-drei`, `r3f-best-practices`, `threejs-materials`, `threejs-lighting`, `threejs-animation`, `threejs-loaders`, `threejs-performance`, `impeccable`).
2. **Bảo toàn 21 route tiếng Việt, ID nội dung & `data-ocid`:** Không đổi URL (`/tu-vung`, `/kanji`, `/kanji/tra-cuu`, `/ngu-phap`, `/ngu-phap/$patternId`, `/doc-hieu`, `/doc-hieu/$passageId`, `/tu-doc`, `/luyen-de`, `/luyen-de/$examId`, `/so-tay`, `/tien-do`, `/tai-khoan`, `/gioi-thieu`, `/tra-nhanh`); giữ trọn ID N4 (`1.182 / 118 / 388 / 148`), không có quiz ở `/ngu-phap/$patternId`, giữ `"Bạn chưa có tiến độ nào"` ở `/tien-do`, giữ `<= 1 .hanko`/view, `scrollWidth <= 360px` và 5 tab Mobile `>= 44×44px`.
3. **100% Offline, 0 CDN, Tauri CSP & Trần APK:** Toàn bộ `.glb`, texture Poly Haven (2K Desktop / 1K Mobile), HDRI và decoder Meshopt/Draco lưu dưới `frontend/public/assets/3d/` (`8–12 MB`, cấm `<Environment preset=...>` và CDN `gstatic`). Workbox loại `assets/3d/**` và `**/exams/**` khỏi precache (dùng runtime caching). Giữ `script-src 'self'` và biên độ Android APK `< 60 MiB` (`.github/workflows/native.yml:228`).
4. **Chữ phẳng HTML/CSS & An toàn in ấn:** 100% Kanji, Furigana (`<ruby><rt>`), tiếng Việt, flashcard và nút điều khiển nằm trên DOM phẳng (không `<Html transform>`, không xoay 3D lên chữ). Gắn `print:hidden` cho lớp 3D để `@media print` in phiếu tập viết Kanji nền trắng sạch.
5. **1 WebGL2 Canvas duy nhất & Dừng vẽ lúc đứng yên:** Gắn duy nhất `<ToriiCorridorStage>` bên ngoài `OwnerContentProvider` (loại trừ `/tra-nhanh`). Dừng redraw liên tục (`frameloop="demand"`) khi camera đứng yên và không còn hiệu ứng hoạt động; bỏ `backdrop-blur-sm` trên Mobile WebView.
6. **Ranh giới `public-open` vs `personal-study` & Chuẩn PowerShell 5.1:** Không làm vỡ `pnpm packs:verify` hoặc `pnpm packs:gate:public-open`; trên Windows PowerShell 5.1 kiểm tra `$LASTEXITCODE` sau từng lệnh thay vì dùng `&&`/`||`.

## Review Focus

1. **Rò rỉ ngữ cảnh WebGL2 & rò rỉ dữ liệu giữa 2 tài khoản (`Task 2`, `Task 10`):** `main.tsx:23-26` đặt `<App />` dưới CẢ `<ContentProvider>` (`key={owner}`) lẫn `<AccountProgress>` (`key={`${owner}:${confirmed}`}`). Gắn `<ToriiCorridorStage />` trong `main.tsx` ở mức anh em với `<AuthProvider>` (kết nối qua `corridorRouteStore`), đồng thời giữ nguyên cách ly tài khoản cho `AccountProgress` và tách trạng thái `pending` vs `guest` ở `AuthProvider` để không ghi nhầm tiến độ vào guest khi session chưa resolve.
2. **Hỏng E2E đồng hồ thi hoặc mất nháp/lượt thi đang dở (`Task 3`):** `ExamRunnerPage.tsx:475, 619` khởi tạo state đúng 1 lần và ghi nháp trực tiếp xuống Dexie. Tuyệt đối KHÔNG áp `staleTime: 60_000` cho query nháp/attempt (`activeAttemptQuery`, `draftQuery`, `attemptsQuery`); chỉ áp TTL dài cho nội dung đề (`exam-document`) và ghim `sha256` của đề cho đến khi nộp xong để SWR không đổi câu hỏi giữa lượt. Giữ `Date.now()` + `setInterval(..., 250)` + `data-ocid="exam_runner.timer_value"` cho `exam-practice.spec.ts` (và chạy kiểm thử trên `personal-study`, tránh bị skip ở `public-open`).
3. **Vỡ Workbox precache, `verify-public-open.ts`, Tauri CSP hoặc trần Android APK `60 MiB` (`Task 6`, `Task 7`, `Task 12`):**
   - `verify-public-open.ts:149, 826` hiện bác toàn bộ `assets/3d/**` -> bắt buộc thêm allowlist manifest nghiêm ngặt cho cả `frontend/public` và `frontend/dist`, và chạy `pnpm packs:gate:public-open` **SAU** `pnpm build` như `ci.yml:46`.
   - Workbox `RegExpRoute` khớp trên `url.href` (có scheme `https://`) chứ không phải `pathname` -> dùng function matcher `({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith(...)` với URL có version; trần precache thực tế là `3 MiB/file` (`vite.config.js:165`).
   - `DRACOLoader` mặc định tạo `Blob` Web Worker bị chặn bởi `worker-src 'self'` -> xuất `.glb` từ Blender bằng **Meshopt** (hoặc hình học LOD gọn không dùng Draco worker) và kiểm thử mở `.glb` nén thật offline dưới CSP release.
   - `mobile/src-tauri/tauri.conf.json:7` dùng chung `../../frontend/dist` trong khi APK 3 ABI baseline là `53.15 MiB / 60 MiB` (`native.yml:251`) -> bắt buộc tách target build cho Mobile (loại `stone-2k` khỏi `dist` của Mobile) và đo kích thước APK release 3 ABI thật.
4. **Bảo toàn checksum Dexie & thứ tự `hasExams` (`Task 1`, `Task 2`):** `packSource.test.ts:261` kiểm chứng phát hiện bản dịch bị sửa sau cài đặt dù giữ nguyên checksum -> chỉ bỏ hash lặp trên snapshot RAM đã xác minh, vẫn giữ kiểm schema + checksum khi đọc mới từ Dexie (gộp lượt đồng thời). Sinh `hasExams` SAU `buildExams` từ đầu ra đề thực tế, cập nhật `packs.ts:501`, `packs.test.ts:167`, chặn `hasExams: true` trong `verify-public-open.ts`, và dùng 1 deadline chung `5s` cho lượt đọc metadata.
5. **Ổn định 3D Environment, Bóng tiếp đất & Demand Loop (`Task 8`, `Task 9`, `Task 12`):** Dùng duy nhất 1 bộ quản lý `<Environment>` + `.dispose()` PMREM cũ (không gắn 2 `<Environment>` đè nhau); bake bóng tiếp đất sắc nét trực tiếp vào chân trụ Torii & đèn đá trong `.glb` thay vì trải `<ContactShadows>` 256px lên 140m (55cm/texel); gọi `invalidate()` trên GSAP `onUpdate`/ánh sáng/cánh hoa, dừng ngay khi khóa thi giữa chuyến bay; chỉ nạp frame đang hoạt động vào `<PerformanceMonitor>`; giữ nguyên `jlpt:motionPreference` & chuỗi `"Thiết bị đang dùng ảnh tĩnh"` và thêm `jlpt:corridorQuality` tách biệt.

---

## 1. Canonical Cross-Workstream TypeScript Interfaces

### 1.1. Nhánh Hiệu năng (`Task 1` .. `Task 6`)

```ts
// 1. packs/index.json backward-compatible extension (packTransport.ts & infra/scripts/src/packs.ts)
export interface PackIndexEntry {
  level: Level;
  version: string;
  path: string;
  profile?: PackProfile;
  /** Optional build-time hint: false skips unnecessary exam index network probes. */
  hasExams?: boolean;
}

// 2. SWR Exam Loader Options (examSource.ts & useExams.ts)
export type ExamLoadFreshness = "fresh" | "cache-hit" | "empty-hint" | "offline-fallback";

export interface LoadExamIndexOptions {
  preferCache?: boolean;
  hasExamsHint?: boolean;
  onRevalidated?: (next: ExamIndex) => void;
  timeoutMs?: number; // default: 5_000 ms for index.json
}

// 3. Stable Content Context without Owner Remount Boundary (useContent.tsx)
export interface ContentState {
  level: Level;
  available: Level[];
  hasExamsByLevel: Partial<Record<Level, boolean>>;
  setLevel: (level: Level) => void;
  pack: ContentPack | null;
  isRefreshing: boolean;
  status: "loading" | "ready" | "error";
  retry: () => void;
  preferenceSync: { pending: boolean; synced: boolean };
}

// 4. Isolated Exam Countdown Contract (ExamTimerBar.tsx & ExamRunnerPage.tsx)
export interface ExamTimerBarProps {
  sectionTitle: string;
  sectionTitleJa: string;
  answered: number;
  total: number;
  status: ExamSectionStatus;
  fallbackRemainingSeconds: number;
  deadlineMs?: number;
  onTimeout?: (nowMs: number) => void;
}

// 5. Event-Driven Progress Sync Config (core/sync/index.ts)
export interface ProgressSyncOptions {
  store: ProgressSyncStore;
  remote: ProgressRemote;
  owner: string;
  onChange?: () => void;
  onComplete?: () => void;
  onError?: (error: unknown) => void;
  pageSize?: number;
  backgroundIntervalMs?: number; // default: 60_000
  requestTimeoutMs?: number;     // default: 10_000
  pullConcurrency?: number;      // default: 3 (bounded 1..4)
  mutationDebounceMs?: number;   // default: 400
}

export interface ProgressSyncController {
  syncNow(): Promise<void>;
  notifyLocalMutation(): void;
  start(): void;
  stop(): Promise<void>;
}

// 6. Shared Version-Keyed Extension Cache (adapters/extensions/extensionCache.ts)
export interface SharedExtensionCache {
  getMeta(packId: ExtensionPackId): Promise<InstalledExtensionMeta | null>;
  getDictEntries(options?: { dexieOnly?: boolean }): Promise<readonly DictEntry[] | undefined>;
  getPitchMap(level: Level): Promise<ReadonlyMap<string, PitchEntry>>;
  getUnifiedSearchIndex(pack: ContentPack, extEntries?: readonly DictEntry[]): UnifiedSearchIndex;
  invalidate(packId?: ExtensionPackId): void;
}
```

### 1.2. Nhánh 3D Hành lang Torii (`frontend/src/scene/corridorTypes.ts` — `Task 7` .. `Task 13`)

```ts
export type GateId =
  | "home" | "vocabulary" | "kanji" | "grammar" | "reading"
  | "reader" | "exam" | "notebooks" | "progress" | "account";

export interface ToriiGateDef {
  readonly index: number; // 0..9 cố định, không trùng lặp
  readonly id: GateId;
  readonly routePrefix: string;
  readonly labelVi: string;
  readonly plaqueKanji: string; // 入口, 語, 漢, 文, 読, 自, 試, 帳, 進, 設
  readonly z: number; // -index * GATE_SPACING (m)
  readonly nightByDefaultInLightMode: boolean; // true duy nhất cho Gate 7 (/luyen-de)
}

export interface CorridorRouteTarget {
  readonly gate: ToriiGateDef;
  readonly isSubRoute: boolean;
  readonly subFocusOffsetZ: number; // 0 ở cổng chính, -1.6m khi vào trang con
  readonly isExamRunner: boolean;
}

export type CameraTransitionKind = "instant" | "micro-focus" | "glide" | "crossfade-glide";

export interface CameraPose {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly lookAtY: number;
  readonly lookAtZ: number;
  readonly fov: number;
}

export interface CameraTransitionPlan {
  readonly kind: CameraTransitionKind;
  readonly direction: "forward" | "backward" | "stay";
  readonly gateDelta: number;
  readonly durationSec: number; // 0 | 0.45 | 1.2 | 1.35 | 0.38
  readonly targetPose: CameraPose;
  readonly preFadeJumpZ?: number; // targetPose.z ± 2.0m cho crossfade-glide
}

export type QualityPreference = "auto" | "high" | "eco" | "static2d";
export type ResolvedQualityTier = "high" | "balanced" | "eco" | "static2d";

export interface QualityBudget {
  readonly tier: ResolvedQualityTier;
  readonly dpr: readonly [number, number];
  readonly textureTier: "2k" | "1k";
  readonly dynamicShadows: boolean;
  readonly contactShadows: boolean;
  readonly showFarTrees: boolean;
  readonly petalCount: number;
  readonly idleDemandLoop: boolean;
  readonly allowShellBlur: boolean;
}

export interface ToriiAssetManifest {
  readonly models: {
    readonly toriiLod0: string;
    readonly toriiLod1: string;
    readonly lanternLod0: string;
    readonly lanternLod1: string;
    readonly sakuraLod0: string;
    readonly sakuraLod1: string;
    readonly fenceLod0: string;
  };
  readonly textures: {
    readonly stone2k: { readonly map: string; readonly normalMap: string; readonly roughnessMap: string };
    readonly stone1k: { readonly map: string; readonly normalMap: string; readonly roughnessMap: string };
  };
  readonly env: {
    readonly morningHdr: string;
    readonly nightHdr: string;
  };
  readonly decoderPath: string; // "/assets/3d/decoders/"
}

export interface ToriiTelemetrySnapshot {
  readonly activeTier: ResolvedQualityTier;
  readonly gateIndex: number;
  readonly cameraZ: number;
  readonly atmosphereBlend: number; // 0 = sáng sớm, 1 = đêm đèn đá
  readonly petalsPaused: boolean;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly lastFrameMs: number;
  readonly avgFps: number;
  readonly renderedFramesWhenIdle: number;
}
```

---

## 2. Chi tiết Kế hoạch Coding Từng Task (`Task 1` .. `Task 13`)

### Task 1 (`TK-01`): Offline-first SWR cho Luyện đề, cờ `hasExams?`, tắt retry `not-found` & prefetch

- **Skills Required:** `diagnosing-bugs`, `tdd`, `ponytail`, `verification-before-completion`
- **Goal:** Xóa hoàn toàn độ trễ `7.5s–127s` trên `/luyen-de` và `ProgressPage` cho cả hai trường hợp có đề (`< 50 ms` từ Dexie cache) và không có đề (`< 300 ms`, `0 ms` khi có `hasExams: false`, 0 retry).
- **Files:**
  - Modify: `infra/scripts/src/packs.ts:53-58, 158-178, 324-440, 465-505`
  - Modify: `infra/scripts/src/build-packs.ts:166-185`
  - Modify: `frontend/src/adapters/content-pack/packTransport.ts:12-40, 117-169`
  - Modify: `frontend/src/adapters/content-pack/examSource.ts:20-310`
  - Modify: `frontend/src/main.tsx:19`
  - Modify: `frontend/src/hooks/useExams.ts:22-56`
  - Modify: `frontend/src/pages/ExamListPage.tsx:60-168`
  - Modify: `frontend/src/components/Layout.tsx:307-324` & `frontend/src/pages/HomePage.tsx:156-165`
  - Test: `frontend/src/adapters/content-pack/examSource.test.ts`, `frontend/src/hooks/useExams.test.tsx` (Create), `infra/scripts/src/packs.test.ts`
- **Interfaces:**
  - *Consumes:* `PackIndexEntry.hasExams`, `examStore.getCachedIndex`, `useContent().hasExamsByLevel`
  - *Produces:* `LoadExamIndexOptions`, `prefetchExamIndex()`, `shouldRetryExamQuery()`
- **Steps:**
  - [ ] **Step 1 (Red):** Viết unit test trong `examSource.test.ts` & `useExams.test.tsx`: (a) `loadExamIndex` trả bản Dexie cache `< 20 ms` kể cả khi `fetch` treo 4s và gọi `onRevalidated` khi remote có bản mới; (b) `hasExamsHint: false` trả `exams: []` với `0` lần gọi `fetch`; (c) `useExamIndex` gặp `not-found` kết thúc sau đúng `1` attempt (`retry: false`); (d) `packs.ts` ghi `hasExams: false` cho `public-open` / N3 và `hasExams: true` cho N4 `personal-study`.
  - [ ] **Step 2 (Green — Build & Transport):** Cập nhật `build-packs.ts`, `packs.ts`, `packTransport.ts` hỗ trợ `hasExams?: boolean` tương thích ngược (`undefined` vẫn hợp lệ).
  - [ ] **Step 3 (Green — Exam SWR & Timeout):** Trong `examSource.ts`, tách `INDEX_FETCH_TIMEOUT_MS = 5_000`, thêm `preferCache` SWR, short-circuit `hasExamsHint === false`, và negative-cache theo phiên (TTL 5 phút, xóa khi revalidate thủ công hoặc sự kiện `online`).
  - [ ] **Step 4 (Green — QueryClient & Prefetch):** Cấu hình `QueryClient` tại `main.tsx:19` (`staleTime: 60_000`, `gcTime: 10 * 60_000`, `refetchOnWindowFocus: false`, custom `retry` không retry lỗi định tính); cập nhật `useExams.ts`, nút "Làm mới" ở `ExamListPage.tsx`, và `prefetchExamIndex` khi hover `/luyen-de` hoặc `requestIdleCallback` trên Home.
  - [ ] **Step 5 (Verify):** Chạy `pnpm --filter @luyen/frontend test -- examSource useExams`; `pnpm packs:build`; `pnpm packs:verify`; `pnpm packs:gate:public-open`; `pnpm typecheck`.

---

### Task 2 (`TK-02`): Tối ưu Pack Startup, gỡ `key={owner}` khỏi `OwnerContentProvider` & non-blocking Auth

- **Skills Required:** `safe-refactor`, `tdd`, `ponytail`, `verification-before-completion`
- **Goal:** Đổi tài khoản hoặc cấp độ có `0` lần unmount `<Layout />` / WebGL2 Canvas; giảm 2 lần `readIndex` xuống 1; tải 9 bảng nội dung song song bằng `Promise.all`; bỏ `JSON.stringify` + SHA-256 main-thread lặp lúc khởi động.
- **Files:**
  - Modify: `frontend/src/adapters/content-pack/packTransport.ts:117-224`
  - Modify: `frontend/src/adapters/content-pack/packSource.ts:30-36, 147-361`
  - Modify: `frontend/src/hooks/useContent.tsx:59-248`
  - Modify: `frontend/src/adapters/auth/session.tsx:80-142`
  - Modify: `frontend/src/components/Layout.tsx:419-448`
  - Test: `frontend/src/hooks/useContent.test.tsx`, `frontend/src/adapters/content-pack/packSource.test.ts`, `frontend/src/adapters/auth/session.test.tsx`
- **Interfaces:**
  - *Consumes:* `PackIndexEntry`, `db.packs`, `db.settings`
  - *Produces:* `ContentState` (`hasExamsByLevel`, `isRefreshing`), `readIndex` deduped, `listAvailableLevelMeta()`
- **Steps:**
  - [ ] **Step 1 (Red):** Viết test: (a) đổi `session.user.id` (`null -> "u1" -> null`) giữ `mountCount === 1` trên cây con; (b) đổi `level` giữ `pack` cũ (`isRefreshing === true`) không trắng màn hình; (c) `listAvailableLevels()` + `loadPack()` trong cùng tick chỉ gọi `fetch("/packs/index.json")` 1 lần; (d) `fetchPack` phát đủ 9 request song song; (e) `latestCached` không gọi `crypto.subtle.digest` trên đường đọc nóng.
  - [ ] **Step 2 (Green — Parallel & Dedupe):** Đổi vòng `for` 9 bảng ở `packTransport.ts:203-220` sang `Promise.all` (vẫn kiểm `TABLE_LIMIT`, SHA-256 từng bảng và `validatePack`) + dedupe in-flight `readIndex(baseUrl)`.
  - [ ] **Step 3 (Green — Pack SWR):** Cập nhật `packSource.ts` trả cache Dexie ngay (tin cậy integrity đã xác minh khi ghi + kiểm nhẹ metadata), kiểm remote nền với timeout `5_000 ms`, xuất `hasExamsByLevel`.
  - [ ] **Step 4 (Green — Stable Tree & Auth):** Gỡ `key={owner ?? GUEST_OWNER}` khỏi `OwnerContentProvider` (`useContent.tsx:63-64`), reset state theo `owner` trong `useEffect`, giữ `previousPack` tại `Layout.tsx:419-448`, và bỏ màn hình chặn chữ thô ở `session.tsx:139` khi không có OAuth `?code=`.
  - [ ] **Step 5 (Verify):** Chạy `pnpm --filter @luyen/frontend test -- useContent packSource session Layout`; `pnpm typecheck`.

---

### Task 3 (`TK-03`): Tách `ExamTimerBar`, memo hóa `ExamQuestionCard`/`RubyText` & bỏ ép Skeleton

- **Skills Required:** `diagnosing-bugs`, `safe-refactor`, `tdd`, `verification-before-completion`
- **Goal:** Triệt tiêu hoàn toàn re-render danh sách câu hỏi mỗi giây khi đồng hồ thi chạy và bỏ chớp Skeleton mỗi lần mở lại đề đã cache.
- **Files:**
  - Modify: `frontend/src/components/exam/ExamTimerBar.tsx:1-97`
  - Modify: `frontend/src/pages/ExamRunnerPage.tsx:530-535, 762-795, 1600-1665, 1731-1769`
  - Modify: `frontend/src/components/exam/ExamQuestionCard.tsx:21-43, 152, 269`
  - Modify: `frontend/src/components/exam/RubyText.tsx:22-35`
  - Modify: `frontend/src/components/lookup/InteractiveJaText.tsx:289-293`
  - Modify: `frontend/src/adapters/local-store/exams.ts:444-473`
  - Test: `frontend/src/pages/ExamRunnerPage.test.tsx`, `tests/web/exam-practice.spec.ts`
- **Interfaces:**
  - *Consumes:* `computeRemainingSeconds`, `formatCountdown`, `ExamSectionStatus`
  - *Produces:* `ExamTimerBarProps` (isolated countdown), memoized `ExamQuestionCard` & `RubyText`
- **Steps:**
  - [ ] **Step 1 (Red):** Viết test render-count bằng `vi.useFakeTimers()`: tiến `5_000 ms` (20 ticks × 250 ms) → `ExamTimerBar` cập nhật đúng và gọi `onTimeout` khi hết giờ, còn `ExamQuestionCard` có `0` re-render thêm; thêm test `examStore.getCachedExam` trả cache bộ nhớ ở lần đọc 2.
  - [ ] **Step 2 (Green — Isolate Timer):** Chuyển state `remainingSeconds` + `Date.now()` + `window.setInterval(tick, 250)` vào `ExamTimerBar.tsx`, dùng `timeoutFiredRef` bảo đảm `onTimeout` chỉ bắn 1 lần mỗi `deadlineMs`, giữ nguyên `data-ocid="exam_runner.timer_bar"` và `data-ocid="exam_runner.timer_value"`.
  - [ ] **Step 3 (Green — Memo & Cache):** Bọc `React.memo(ExamQuestionCard)` với stable callback `(questionId, choiceIndex)`, bọc `useMemo` trong `RubyText.tsx:30` & `InteractiveJaText.tsx:289-293`, bỏ điều kiện `!isFetchedAfterMount` ở `ExamRunnerPage.tsx:1744-1746` khi `data !== undefined`, và thêm in-memory cache `${level}:${id}:${sha256}` ở `exams.ts:444-473`.
  - [ ] **Step 4 (Clock Contract Check):** Xác minh tương thích 100% với `page.clock.fastForward(1501*1000)` + `runFor(300)` tại `tests/web/exam-practice.spec.ts:163-194`.
  - [ ] **Step 5 (Verify):** Chạy `pnpm --filter @luyen/frontend test -- ExamRunner ExamQuestionCard RubyText exams`; `pnpm typecheck`.

---

### Task 4 (`TK-04`): Đồng bộ Supabase Event-driven + nền `60s` + `pull` song song theo batch

- **Skills Required:** `safe-refactor`, `tdd`, `ponytail`, `verification-before-completion`
- **Goal:** Xóa polling 11 request tuần tự mỗi 10s; chuyển sang đồng bộ theo sự kiện (mutation/visible/online) + nền `60s` (0 request khi ẩn tab) + `pull` song song concurrency `3`.
- **Files:**
  - Modify: `frontend/src/core/sync/index.ts:105-258`
  - Modify: `frontend/src/adapters/auth/AccountProgress.tsx:83-159`
  - Modify: `frontend/src/hooks/useContent.tsx:118-157`
  - Test: `frontend/src/core/sync/index.test.ts`, `frontend/src/adapters/auth/AccountProgress.test.tsx`
- **Interfaces:**
  - *Consumes:* `ProgressSyncStore`, `ProgressRemote`, `PROGRESS_KINDS`
  - *Produces:* `ProgressSyncOptions`, `ProgressSyncController` (`notifyLocalMutation`)
- **Steps:**
  - [ ] **Step 1 (Red):** Viết unit test: (a) `document.visibilityState === "hidden"` trong `180_000 ms` → `0` lần gọi `remote.pull`/`push`; (b) chuyển `"visible"` → gọi `syncNow()` ngay; (c) gọi `notifyLocalMutation()` 5 lần trong `100 ms` → gom thành `1` lần sync sau `400 ms`; (d) `pullConcurrency = 3` giới hạn tối đa 3 promise đồng thời và tuân thủ `AbortSignal`.
  - [ ] **Step 2 (Green — Sync Engine):** Cập nhật `core/sync/index.ts` với `DEFAULT_BACKGROUND_INTERVAL_MS = 60_000`, `DEFAULT_PULL_CONCURRENCY = 3`, visibility listener và `notifyLocalMutation()`.
  - [ ] **Step 3 (Green — Wire Outbox & Level Sync):** Gắn `notifyLocalMutation()` trong `AccountProgress.tsx` khi `progressOutbox` tăng; chuyển `syncLevelPreference` trong `useContent.tsx:118-157` sang event-driven + nền `60_000 ms`, tạm dừng khi `document.hidden`.
  - [ ] **Step 4 (Regression Check):** Giữ nguyên quarantine `DETERMINISTIC_REJECTION_CODES`, `AbortController`, và giải xung đột `exam_attempts`.
  - [ ] **Step 5 (Verify):** Chạy `pnpm --filter @luyen/frontend test -- sync AccountProgress useContent`; `pnpm typecheck`.

---

### Task 5 (`TK-05`): Shared Extension Cache theo `version:sha256` & lazy-mount `GlobalSearchDialog`

- **Skills Required:** `safe-refactor`, `tdd`, `ponytail`, `verification-before-completion`
- **Goal:** `0` lượt đọc/index `dict-javi-core` lúc boot khi dialog tìm kiếm đóng; dùng chung 1 bộ đệm bộ nhớ theo `packId:version:sha256` cho toàn app.
- **Files:**
  - Create: `frontend/src/adapters/extensions/extensionCache.ts`
  - Modify: `frontend/src/adapters/extensions/dexieExtensionStore.ts:602-631`
  - Modify: `frontend/src/adapters/extensions/nativeFsExtensionStore.ts:182-218`
  - Modify: `frontend/src/adapters/extensions/kanjivgSource.ts:171-192` & `frontend/src/hooks/useKanjiVg.ts:15-27`
  - Modify: `frontend/src/hooks/useGlobalSearch.ts:12-74`
  - Modify: `frontend/src/components/dictionary/GlobalSearchDialog.tsx:173-185`
  - Modify: `frontend/src/pages/VocabularyPage.tsx:119-195`, `frontend/src/pages/LocalReaderPage.tsx:415-460`, `frontend/src/pages/QuickLookupPage.tsx:107-143`
  - Test: `frontend/src/adapters/extensions/extensionCache.test.ts` (Create), `frontend/src/components/dictionary/GlobalSearchDialog.test.tsx`, `frontend/src/pages/QuickLookupPage.test.tsx`
- **Interfaces:**
  - *Consumes:* `extensionPackStore`, `subscribePackMutations`, `validateDictPack`, `buildUnifiedSearchIndex`
  - *Produces:* `sharedExtensionCache: SharedExtensionCache`, `useGlobalSearch(query, limit, preferredReading, enabled)`
- **Steps:**
  - [ ] **Step 1 (Red):** Viết test: (a) render `<GlobalSearchDialog />` đang đóng → `getEntryJson` bị gọi `0` lần; (b) mở dialog + mount `VocabularyPage` + `LocalReaderPage` → chỉ đọc `dict-javi-core` đúng `1` lần; (c) sự kiện `enqueuePackMutation("dict-javi-core", ...)` tự xóa cache để nạp bản mới.
  - [ ] **Step 2 (Green — Shared Cache):** Tạo `extensionCache.ts` (cache `getMeta`, `DictEntry[]`, `PitchMap`, `WeakMap<ContentPack, UnifiedSearchIndex>`, hỗ trợ `{ dexieOnly?: boolean }` cho `QuickLookupPage`, tự invalidate qua `subscribePackMutations`).
  - [ ] **Step 3 (Green — Lazy GlobalSearch & Consumers):** Truyền `open` vào `useGlobalSearch` tại `GlobalSearchDialog.tsx`; chuyển `VocabularyPage`, `LocalReaderPage`, `QuickLookupPage` sang dùng `sharedExtensionCache`.
  - [ ] **Step 4 (Green — KanjiVG & Meta Cache):** Gộp đọc `getMeta` trong `kanjivgSource.ts` + `useKanjiVg.ts` và bỏ validate lặp tại `kanjivgSource.ts:187`.
  - [ ] **Step 5 (Verify):** Chạy `pnpm --filter @luyen/frontend test -- extensionCache GlobalSearchDialog QuickLookupPage LocalReaderPage kanjivg`; `pnpm typecheck`.

---

### Task 6 (`TK-06`): Route `React.lazy`, tách vendor chunk, Workbox runtime cache & Font Preload

- **Skills Required:** `safe-refactor`, `ponytail`, `verification-before-completion`
- **Goal:** Giảm `index-*.js` từ `1,204 KB` xuống `< 380 KB`, cấu hình Workbox runtime caching an toàn cho packs/exams và `assets/3d/**`, và loại bỏ FOUT/CLS font Việt-Nhật.
- **Files:**
  - Modify: `frontend/src/App.tsx:15-35, 74-94, 121-229`
  - Modify: `frontend/vite.config.js:85-98, 159-176` *(phối hợp với `Task 7`)*
  - Modify: `frontend/index.html:11-16`
  - Modify: `frontend/src/index.css:5-32`
  - Modify: `frontend/src/scene/tokens.ts:59-60`
  - Test: `frontend/src/App.test.tsx` (hoặc smoke routes), đo kích thước `frontend/dist/assets/index-*.js`
- **Interfaces:**
  - *Consumes:* Router routes trong `App.tsx`, cấu hình `vite-plugin-pwa`
  - *Produces:* `prefetchRouteChunk(to: string)`, Workbox `runtimeCaching` rules, font preload & metric fallback
- **Steps:**
  - [ ] **Step 1 (Red / Baseline):** Ghi kích thước hiện tại của `frontend/dist/assets/index-*.js` (`1,204 KB`) và viết kiểm tra build khẳng định `index-*.js < 380 KB` + precache manifest không chứa `assets/3d/` hay `exams/`.
  - [ ] **Step 2 (Green — Lazy Routes):** Chuyển các trang nặng trong `App.tsx` sang `React.lazy` kèm `<Suspense fallback={<RouteFallback />}>` không nhảy layout + helper `prefetchRouteChunk(to)` khi hover/focus link nav; giữ `/tra-nhanh` nhẹ tối đa cho cửa sổ nền Tauri Desktop.
  - [ ] **Step 3 (Green — Vite Chunks & Workbox):** Cập nhật `vite.config.js`: `manualChunks` tách `react-vendor`, `tanstack-vendor`, `supabase-vendor`, `dexie-vendor`, `radix-vendor`, `three-vendor`, `motion-vendor`; thêm `globIgnores: ["assets/3d/**", "**/exams/**"]`; thêm `runtimeCaching` `CacheFirst` cho `/^\/assets\/3d\//i` và `StaleWhileRevalidate` cho `/^\/packs\/(?:n[1-5]\/exams\/|n3\/)/` (khi không bị chặn bởi `public-open`).
  - [ ] **Step 4 (Green — Fonts):** Thêm `<link rel="preload" as="font" type="font/woff2" crossorigin>` cho `PlusJakartaSans.woff2` và `Fraunces.woff2` vào `frontend/index.html`; thêm `@font-face` fallback metric `size-adjust` trong `frontend/src/index.css`; sửa `MINCHO_FONT_FAMILY` tại `frontend/src/scene/tokens.ts:59-60` bổ sung `"Noto Serif JP", "Noto Serif CJK JP"`.
  - [ ] **Step 5 (Verify):** Chạy `pnpm typecheck`; `pnpm build`; kiểm tra `frontend/dist/assets/index-*.js < 380 KB`; `pnpm packs:verify`; `pnpm packs:gate:public-open`.

---

### Task 7 (`TK-07`): Tài nguyên 3D Blender 5.3.1 + Poly Haven (CC0), cài `@react-three/drei@10.7.9`, CSP & PWA

- **Skills Required:** `threejs-asset-pipeline`, `threejs-loaders`, `threejs-materials`, `threejs-lighting`, `ponytail`
- **Mandatory 3D Tools:** **Blender 5.3.1 MCP** + **Poly Haven (CC0)** + **`@react-three/drei@10.7.9`**
- **Goal:** Tạo trọn bộ tài nguyên 3D chân thực theo ảnh mẫu (`media_1796892252350_e78241f6.jpg`) lưu cục bộ (`8–12 MB`, 2K Desktop / 1K Mobile, 0 CDN), cài `@react-three/drei@10.7.9`, và căn chỉnh Tauri CSP + Workbox + ghi công CC0.
- **Files:**
  - Create:
    - `frontend/public/assets/3d/models/torii-gate-lod0.glb` & `torii-gate-lod1.glb`
    - `frontend/public/assets/3d/models/stone-lantern-lod0.glb` & `stone-lantern-lod1.glb`
    - `frontend/public/assets/3d/models/sakura-tree-lod0.glb` & `sakura-tree-lod1.glb`
    - `frontend/public/assets/3d/models/shrine-fence-lod0.glb`
    - `frontend/public/assets/3d/textures/stone-2k/` & `stone-1k/` (Poly Haven `stone_pavers` / `stone_tiles_02` / `rectangular_paving`)
    - `frontend/public/assets/3d/env/morning-1k.hdr` (`greenwich_park` / `park_bench`) & `night-1k.hdr` (`moonlit_golf` / `courtyard_night`)
    - `frontend/public/assets/3d/decoders/` (Meshopt/Draco self-hosted cục bộ)
    - `frontend/src/scene/assetManifest.ts`
    - `infra/scripts/src/verify-3d-assets.mjs`
  - Modify:
    - `frontend/package.json` (thêm `"@react-three/drei": "10.7.9"`)
    - `desktop/src-tauri/tauri.conf.json:37-38` (`img-src 'self' data: blob:`)
    - `mobile/src-tauri/tauri.conf.json:13` (`img-src 'self' data: blob:`)
    - `NOTICE` & `frontend/src/pages/AboutPage.tsx` (ghi công Poly Haven CC0 cho texture đá & HDRI)
  - Test: `frontend/src/scene/assetManifest.test.ts` (Create)
- **Interfaces:**
  - *Consumes:* Không.
  - *Produces:* `TORII_ASSET_MANIFEST: ToriiAssetManifest`, `configureGltfDecoders()`, `infra/scripts/src/verify-3d-assets.mjs`.
- **Steps:**
  - [ ] **Step 1 (Red):** Tạo `assetManifest.test.ts` & `verify-3d-assets.mjs` kiểm tra: mọi đường dẫn bắt đầu bằng `/assets/3d/` (0 URL ngoài), đủ file `.glb`/texture 2K+1K/HDRI/decoder trên đĩa, tổng `assets/3d/` `<= 12 MB`, CSP Desktop+Mobile giữ `script-src 'self'` và có `img-src 'self' data: blob:`.
  - [ ] **Step 2 (Install & Blender/Poly Haven Authoring):** Chạy `pnpm --filter @luyen/frontend add @react-three/drei@10.7.9`. Dùng Blender 5.3.1 MCP tải asset Poly Haven CC0 (`stone_pavers`/`stone_tiles_02`/`rectangular_paving`, `greenwich_park`/`park_bench`, `moonlit_golf`/`courtyard_night`); dựng 1 cổng Myōjin Torii mẫu (mái *kasagi* đen uốn cong, cột đỏ son `#C83A1A` bo cạnh bắt sáng, chân đế *nemaki* đen, *nuki* + khung *hengaku*), đèn đá *tōrō* có lõi hộp giấy phát sáng tách riêng, cây anh đào lộ thân/cành và khoảng trời giữa cụm hoa, hàng rào *tamagaki*; xuất LOD0 + LOD1 nén `.glb` và 2 tầng texture đá 2K/1K.
  - [ ] **Step 3 (Decoders & Manifest):** Đặt bộ giải mã Meshopt/Draco cục bộ vào `frontend/public/assets/3d/decoders/` và viết `assetManifest.ts` cấu hình `useGLTF.setDecoderPath("/assets/3d/decoders/")`.
  - [ ] **Step 4 (CSP & Attribution):** Cập nhật `img-src` trong 2 file `tauri.conf.json` (Desktop + Mobile) và ghi công Poly Haven (CC0) trong `NOTICE` & `AboutPage.tsx`.
  - [ ] **Step 5 (Verify):** Chạy `node infra/scripts/src/verify-3d-assets.mjs`; `pnpm --filter @luyen/frontend test src/scene/assetManifest.test.ts`; `pnpm typecheck`.

---

### Task 8 (`TK-08`): Bản đồ 10 Cổng Torii, Động học Camera & Hệ Chất lượng 4 mức

- **Skills Required:** `threejs-fundamentals`, `threejs-animation`, `tdd`, `ponytail`
- **Goal:** Khóa chặt logic thuần (test được 100% không cần GPU) cho 10 cổng cố định không trùng, đường đi camera xuyên lòng cổng (`1.2s` / mờ `0.38s` / nối mượt bấm liên tiếp / profile dọc `360px`), và hệ chất lượng 4 mức.
- **Files:**
  - Create: `frontend/src/scene/corridorTypes.ts`, `frontend/src/scene/corridorMap.ts`, `frontend/src/scene/cameraRig.ts`, `frontend/src/scene/qualityTier.ts`
  - Modify: `frontend/src/core/motion.ts:1-28`, `frontend/src/hooks/useMotionPreference.ts:1-242`, `frontend/src/pages/AccountPage.tsx:69-171`
  - Test: `frontend/src/scene/corridorMap.test.ts`, `frontend/src/scene/cameraRig.test.ts`, `frontend/src/scene/qualityTier.test.ts` (Create)
- **Interfaces:**
  - *Consumes:* `corridorTypes.ts`.
  - *Produces:* `TORII_GATES`, `resolveCorridorTarget(pathname)`, `computeRestingPose(target, viewport)`, `planCameraTransition(from, to, liveZ, viewport, reducedMotion)`, `resolveQualityBudget(pref, env, autoStep)`.
- **Steps:**
  - [ ] **Step 1 (Red — Map & Camera):** Viết `corridorMap.test.ts` (phủ đủ 21 route, 10 cổng không trùng, `/tra-nhanh` trả `null`) và `cameraRig.test.ts` (`y = 1.6m` Desktop, profile dọc `360×800`, `Δ=1 -> 1.2s`, `Δ=2 -> 1.35s`, `Δ=5 -> crossfade-glide 0.38s + 2.0m`, ngắt giữa chừng tiếp tục từ `liveZ` không giật lùi, `reducedMotion -> instant`).
  - [ ] **Step 2 (Red — Quality Tier):** Viết `qualityTier.test.ts` kiểm tương thích ngược `jlpt:motionPreference`, thứ tự hạ bậc Android (`farTrees -> petals -> dynamicShadows -> dpr -> static2d`) và bảo toàn `nearGate + stonePath + contactShadows` ở mức `eco`.
  - [ ] **Step 3 (Green — Core Logic):** Cài đặt `corridorTypes.ts`, `corridorMap.ts`, `cameraRig.ts`, `qualityTier.ts`.
  - [ ] **Step 4 (Green — Hook & Settings):** Mở rộng `core/motion.ts`, `useMotionPreference.ts` và thêm cụm 4 nút `Tự động / Cao / Tiết kiệm pin / Tĩnh 2D` (`min-h-11`, `aria-pressed`, giữ nguyên `data-ocid="account.motion.switch"`) tại `AccountPage.tsx:69-171`.
  - [ ] **Step 5 (Verify):** Chạy `pnpm --filter @luyen/frontend test src/scene/ src/core/motion`; `pnpm typecheck`.

---

### Task 9 (`TK-09`): Cảnh 3D Hành lang Torii, Cây Anh đào, Đèn đá & Ánh sáng Ngày ↔ Đêm

- **Skills Required:** `threejs-react-three-fiber`, `threejs-impl-drei`, `r3f-best-practices`, `threejs-materials`, `threejs-lighting`, `threejs-performance`
- **Mandatory 3D Tools:** **Three.js + R3F + Drei (`useGLTF`, `useTexture`, `Instances`, `Detailed`, `Environment files=...`, `ContactShadows`, `BakeShadows`, `Preload`)**
- **Goal:** Dựng cảnh 3D hành lang 10+3 cổng Torii, đường đá Poly Haven 2K/1K, đèn đá *tōrō*, cây anh đào lộ cành/trời, cánh hoa GPU né vùng đọc NDC, nội suy mượt Sáng ↔ Đêm (0 chớp trắng/đen) và dừng `frameloop="demand"` khi đứng yên/khóa thi.
- **Files:**
  - Create: `frontend/src/scene/toriiTextures.ts`, `frontend/src/scene/SakuraPetals.tsx`, `frontend/src/scene/ToriiAtmosphere.tsx`, `frontend/src/scene/ToriiCorridorScene.tsx`
  - Modify: `frontend/src/scene/tokens.ts:59-61`
  - Test: `frontend/src/scene/ToriiCorridorScene.test.tsx` (Create)
- **Interfaces:**
  - *Consumes:* `TORII_ASSET_MANIFEST`, `TORII_GATES`, `CorridorRouteTarget`, `CameraTransitionPlan`, `QualityBudget`, `ResolvedTheme`, `examLocked`.
  - *Produces:* `<ToriiCorridorScene target theme budget examLocked onReady onGateClick />`.
- **Steps:**
  - [ ] **Step 1 (Red):** Viết `ToriiCorridorScene.test.tsx`: (a) `resolveAtmosphereTarget(gateIndex, theme)` trả `1` tại Gate 7 (Light) và mọi cổng (Dark), `0` tại Gate 1–6 & 8–10 (Light); (b) `shouldKeepRendering(...)` trả `false` khi camera đứng yên, ánh sáng đã hội tụ và `examLocked || eco || hidden`; (c) atlas *hengaku* đủ 10 ký tự `入口/語/漢/文/読/自/試/帳/進/設`.
  - [ ] **Step 2 (Green — Textures & GPU Petals):** Viết `toriiTextures.ts` (atlas *hengaku* + bóng lá *komorebi* + cánh hoa, có `.dispose()` đầy đủ) và `SakuraPetals.tsx` (1 draw call `ShaderMaterial`, mặt nạ NDC giảm alpha xuống `0.10` ở vùng đọc giữa, `uPaused` khi khóa thi, 0 allocation trong `useFrame`).
  - [ ] **Step 3 (Green — Day/Night Atmosphere):** Viết `ToriiAtmosphere.tsx` dùng `<Environment files="/assets/3d/env/..." />` cục bộ (cấm `preset=`), vòm trời shader nội suy sống `morning ↔ night`, `DirectionalLight` nắng xiên trái `(-14, 18, 12)` kèm shadow map `1024px` chỉ bật khi `budget.dynamicShadows`, hộp đèn đá *tōrō* phát sáng + vùng sáng vàng dưới chân đèn khi `atmosphereBlend > 0.15`.
  - [ ] **Step 4 (Green — Instanced Corridor & Demand Loop):** Viết `ToriiCorridorScene.tsx` lắp ráp 13 cổng Torii, đèn đá, hàng rào, cây anh đào bằng Drei `useGLTF` (preloaded) + `<Instances>` + `<Detailed>`, lối đá Poly Haven chọn 2K/1K theo `budget.textureTier`, `<ContactShadows frames={1} />` / `<BakeShadows />`, `<Preload all />`, điều khiển camera qua GSAP `overwrite: "auto"` ghi thẳng vào `camera.position` (tuyệt đối không `setState` trong `useFrame`), gọi `invalidate()` chỉ khi đang chuyển động/hội tụ.
  - [ ] **Step 5 (Verify):** Chạy `pnpm --filter @luyen/frontend test src/scene/`; `pnpm typecheck`.

---

### Task 10 (`TK-10`): Vỏ WebGL2 Đơn nhất Bền bỉ, SVG Dự phòng & Tích hợp App Shell

- **Skills Required:** `threejs-react-three-fiber`, `r3f-best-practices`, `safe-refactor`, `tdd`
- **Goal:** Bảo đảm toàn ứng dụng chạy đúng 1 WebGL2 Canvas bền bỉ ngoài `OwnerContentProvider`, không tạo canvas ở `/tra-nhanh`, gỡ `DeskHeroStage`, cho phép bấm Cổng 1 ở Home và giữ camera/nút đứng yên tuyệt đối khi lật flashcard/chấm FSRS.
- **Files:**
  - Create: `frontend/src/scene/ToriiCorridorFallback.tsx`, `frontend/src/scene/ToriiCorridorCanvas.tsx`, `frontend/src/scene/ToriiCorridorStage.tsx`
  - Modify: `frontend/src/App.tsx:74-94`, `frontend/src/pages/HomePage.tsx:14, 59-107`, `frontend/src/pages/VocabularyPage.tsx`, `frontend/src/components/vocabulary/Flashcard.tsx`
  - Test: `frontend/src/scene/ToriiCorridorStage.test.tsx` (Create)
- **Interfaces:**
  - *Consumes:* `ToriiCorridorScene`, `resolveCorridorTarget`, `useMotionPreference`, `useThemePreference`, `useExamTimedLock`.
  - *Produces:* `<ToriiCorridorStage pathname onNavigateToGate />`.
- **Steps:**
  - [ ] **Step 1 (Red):** Viết `ToriiCorridorStage.test.tsx`: (a) `pathname === "/tra-nhanh"` trả `null`; (b) `reduced`/`static2d` chỉ render `ToriiCorridorFallback` (`data-scene-theme`), không gọi lazy import canvas; (c) chuyển `/` → `/tu-vung` → `/kanji` giữ đúng 1 instance `ToriiCorridorCanvas`; (d) gắn class `print:hidden`.
  - [ ] **Step 2 (Green — SVG Fallback):** Viết `ToriiCorridorFallback.tsx` (2 bảng màu Sáng Haru Sandō & Đêm Yozakura, ID `#torii-sky-gradient`, `#torii-stone-path`, 0 font ngoài).
  - [ ] **Step 3 (Green — Persistent Canvas & Stage):** Viết `ToriiCorridorCanvas.tsx` (`frameloop="demand"`, `shadows="percentage"`, `alpha: false`, `gl.compileAsync`, `ErrorBoundary3D`, `webglcontextlost`, `visibilitychange`) và `ToriiCorridorStage.tsx` (`fixed inset-0 z-0 print:hidden torii-stage-root`).
  - [ ] **Step 4 (Green — Shell & Home Portal):** Gắn `<ToriiCorridorStage />` tại `App.tsx` bên ngoài `<Outlet />` (sau khi `Task 2` đã bỏ `key={owner}`), gỡ `DeskHeroStage` khỏi `HomePage.tsx`, thêm nút tương tác Cổng 1 (`data-ocid="home.gate1.portal_button"`), và xác minh `Flashcard.tsx` / `VocabularyPage.tsx` không phát sinh chuyển tuyến hay lay camera khi lật thẻ/chấm FSRS.
  - [ ] **Step 5 (Verify):** Chạy `pnpm --filter @luyen/frontend test`; `pnpm typecheck`.

---

### Task 11 (`TK-11`): Bề mặt Washi + Gỗ Hinoki Phẳng, Chuyển cảnh Chiều sâu & Dọn Motion

- **Skills Required:** `impeccable`, `ponytail`, `safe-refactor`, `tdd`
- **Goal:** Token hóa trọn bộ 232 vị trí bề mặt thẻ sang Washi + gỗ Hinoki phẳng sắc nét, bỏ `backdrop-blur-sm` trên Mobile WebView, đồng bộ `PageTransition` theo trục Z, ẩn 3D khi in phiếu tập viết và dừng Lenis rAF nhàn rỗi trên mobile.
- **Files:**
  - Modify: `frontend/src/index.css:34-155, 246-333`
  - Modify: `frontend/src/components/Layout.tsx:297-305, 417-452, 548-555`
  - Modify: `frontend/src/components/motion/PageTransition.tsx:1-56`
  - Modify: `frontend/src/components/motion/HomeSmoothScroll.tsx:1-52`
  - Modify: `frontend/src/components/motion/PaperTiltCard.tsx:1-161`
  - Modify: `frontend/src/pages/HomePage.tsx:40-182`
  - Test: `frontend/src/components/Layout.test.tsx`, `frontend/src/components/motion/PageTransition.test.tsx` (Create)
- **Interfaces:**
  - *Consumes:* `corridorMap.ts`, `useMotionPreference`, `useExamTimedLock`.
  - *Produces:* Hệ token CSS Washi/Hinoki + `<PageTransition routeKey direction />`.
- **Steps:**
  - [ ] **Step 1 (Red):** Mở rộng `Layout.test.tsx` & tạo `PageTransition.test.tsx`: (a) không `backdrop-blur-sm` vô điều kiện trên mobile header/bottom bar; (b) `PageTransition` chạy đúng chiều `forward`/`backward` và tắt ở `reduced`; (c) `@media print` ẩn `.torii-stage-root`.
  - [ ] **Step 2 (Green — CSS Tokens):** Token hóa `--hinoki-border`, `--surface-card-alpha` (`0.88` mặc định, `0.94` khi `html[data-exam-timed-lock="true"]`) và `.desktop-blur-safe` (chỉ bật ở `@media (hover: hover) and (pointer: fine)` khi `html[data-quality-tier="high"]`) trong `frontend/src/index.css`.
  - [ ] **Step 3 (Green — Layout & Home):** Đặt `main` trong `Layout.tsx` ở `relative z-10 bg-transparent`, giữ 9 `NAV_ITEMS` 1 dòng Desktop + 5 tab Mobile (`scrollWidth <= 360`, `>= 44×44px`, `<= 1 .hanko`), mở thoáng phần trên `HomePage.tsx` khoe Cổng 1.
  - [ ] **Step 4 (Green — Motion Cleanup):** Đồng bộ `PageTransition.tsx` theo hướng tiến/lùi cổng (bỏ double-fade với `[data-home-reveal]`), bỏ xoay 3D trên chữ ở `PaperTiltCard.tsx`, tắt Lenis rAF nhàn rỗi trên thiết bị cảm ứng/mobile ở `HomeSmoothScroll.tsx`.
  - [ ] **Step 5 (Verify):** Chạy `pnpm --filter @luyen/frontend test`; `pnpm typecheck`; `pnpm fix`.

---

### Task 12 (`TK-12`): Bộ Giám sát 60 FPS Thích ứng & Tối ưu Mobile / Android WebView

- **Skills Required:** `threejs-performance`, `r3f-best-practices`, `threejs-impl-drei`, `tdd`
- **Mandatory 3D Tools:** **Drei `<PerformanceMonitor>`**, `renderer.info`
- **Goal:** Giữ vững 60 FPS trên Desktop và hạ bậc theo đúng thứ tự ưu tiên trên Android (cắt cây xa → cánh hoa → bóng động → DPR trước khi đụng cổng gần & lối đá), bảo đảm biên độ APK `< 60 MiB`.
- **Files:**
  - Create: `frontend/src/scene/toriiTelemetry.ts`
  - Modify: `frontend/src/scene/ToriiCorridorCanvas.tsx`, `frontend/src/scene/ToriiCorridorScene.tsx`, `infra/scripts/src/verify-3d-assets.mjs`
  - Test: `frontend/src/scene/toriiTelemetry.test.ts` (Create)
- **Interfaces:**
  - *Consumes:* `QualityBudget`, `useMotionPreference().stepDownQualityTier`, `gl.info`.
  - *Produces:* `window.__toriiTelemetry` (`ToriiTelemetrySnapshot`), `<ToriiPerfController />`.
- **Steps:**
  - [ ] **Step 1 (Red):** Viết `toriiTelemetry.test.ts` kiểm tính `avgFps`, `p95FrameMs`, `renderedFramesWhenIdle`, và chu trình hạ bậc `high -> balanced -> eco -> static2d` qua `onDecline`.
  - [ ] **Step 2 (Green — Telemetry & Monitor):** Viết `toriiTelemetry.ts` (vòng đệm tròn 120 mẫu, 0 allocation trong `useFrame`) và gắn Drei `<PerformanceMonitor bounds={(fps) => [48, 57]} flipflops={3} />` trong `ToriiCorridorCanvas.tsx`.
  - [ ] **Step 3 (Green — Priority Visibility Toggle):** Trong `ToriiCorridorScene.tsx`, dùng cờ `visible` (không unmount mesh theo `perf-visibility-toggle`) để tắt lần lượt: (1) cây anh đào xa (`> 30m`), (2) `SakuraPetals`, (3) `castShadow` động — giữ nguyên cổng gần + đường đá 1K + bóng tiếp đất.
  - [ ] **Step 4 (Green — APK Ceiling Check):** Bổ sung cờ `--check-dist` trong `verify-3d-assets.mjs` kiểm tổng `frontend/dist <= 22 MB` nhằm giữ dư địa rộng cho Android APK `< 60 MiB`.
  - [ ] **Step 5 (Verify):** Chạy `pnpm --filter @luyen/frontend test src/scene/`; `pnpm build`; `node infra/scripts/src/verify-3d-assets.mjs --check-dist`.

---

### Task 13 (`TK-13`): Kiểm chứng E2E, Walkthrough 3D, Ảnh chụp, Video & Báo cáo 60 FPS

- **Skills Required:** `diagnosing-bugs`, `tdd`, `e2e`, `web-perf`, `verification-before-completion`
- **Goal:** Xác minh toàn bộ luồng học JLPT, tối ưu mượt, cảnh 3D sáng/đêm, bấm nhanh 2 cổng, bản in, ảnh chụp Desktop + `360px`, video chuyển động ngắn và số liệu đo 60 FPS minh bạch.
- **Files:**
  - Create: `tests/web/torii-corridor.spec.ts`
  - Modify: `tests/web/motion-scene.spec.ts:11-206`, `tests/web/theme-and-mobile-nav.spec.ts:100-110, 253-274`
- **Interfaces:**
  - *Consumes:* `window.__toriiTelemetry`, toàn bộ `data-ocid`.
  - *Produces:* E2E suite xanh + ảnh chụp Desktop (`1280×800`) & Mobile (`360×800`) + video ngắn + báo cáo FPS thực tế.
- **Steps:**
  - [ ] **Step 1 (Migrate E2E):** Cập nhật `motion-scene.spec.ts` & `theme-and-mobile-nav.spec.ts` sang `#torii-sky-gradient` / `ToriiCorridorCanvas` / `/tra-nhanh` (0 canvas), giữ nguyên toàn bộ khẳng định an toàn (`prefers-reduced-motion`, WebGL1 refusal, `webglcontextlost`, `slowFrames`, 5 tab `360×800`, `<= 1 .hanko`, 0 lỗi CSP).
  - [ ] **Step 2 (Author `torii-corridor.spec.ts`):** Kiểm chứng đủ 5 kịch bản: (1) walkthrough `Trang chủ → Từ vựng → lật thẻ & chấm FSRS (deltaCameraZ === 0) → Kanji → Luyện đề (đêm + khóa thi) → quay lại`; (2) bấm nhanh 2 cổng cách `250ms` (không giật lùi); (3) nhảy xa Cổng 2 → 7 (`crossfade-glide`); (4) Mobile `360×800` cổng trên + thẻ dưới + 0 `backdrop-filter`; (5) `@media print` ẩn `.torii-stage-root`.
  - [ ] **Step 3 (Visual & Video Evidence):** Chụp ảnh thực tế Desktop (`1280×800`) và Mobile (`360×800`) + quay video ngắn (`<= 15s` WebM) chuyển cổng tiến/lùi.
  - [ ] **Step 4 (60 FPS Benchmark Report):** Thu thập `window.__toriiTelemetry` (`p50/p95 FPS`, `drawCalls`, `triangles`, `idleFrames === 0`), ghi rõ thiết bị/GPU đã đo và **nêu minh bạch trạng thái đo trên máy Android thật**.
  - [ ] **Step 5 (Full Gate — PowerShell 5.1):** Chạy từng lệnh độc lập và kiểm `$LASTEXITCODE -eq 0` (lưu ý chạy `packs:gate:public-open` **SAU** `pnpm build` giống `ci.yml:46`, và chạy thêm lần E2E `personal-study` cục bộ để xác minh `exam-practice.spec.ts` không bị skip):
    - `pnpm typecheck`
    - `pnpm --filter @luyen/frontend test`
    - `pnpm packs:build`
    - `pnpm packs:verify`
    - `pnpm build`
    - `pnpm packs:gate:public-open`
    - `node infra/scripts/src/verify-3d-assets.mjs --check-dist`
    - `pnpm e2e:web`
