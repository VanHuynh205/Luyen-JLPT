# Project Guidance

## User Preferences

- Nội dung bám theo chuẩn JLPT N4 của Nhật Bản
- Giải thích kanji gồm âm Hán Việt và nghĩa
- Ngữ pháp có nghĩa rõ ràng và nhiều ví dụ
- Giao diện tiếng Việt
- Nội dung từ vựng, kanji, ngữ pháp lấy đầy đủ từ dataset Minna no Nihongo bài 26-50

## Accepted Requirements

- Flashcard từ vựng N4
- Trắc nghiệm kanji gồm từ đơn và từ ghép, có giải thích âm Hán Việt và nghĩa
- Ôn tập cấu trúc ngữ pháp N4 với nghĩa rõ ràng và nhiều ví dụ
- Ôn tập đọc hiểu đoạn văn
- Toàn bộ nội dung dựa trên chuẩn JLPT N4 của Nhật Bản
- Lưu tiến độ theo tài khoản
- Bổ sung từ vựng, ngữ pháp, kanji đầy đủ y như trong file dataset

## Verified Commands

- **typecheck**: `pnpm typecheck`
- **fix**: `pnpm fix`
- **Supabase tests**: see `backend/supabase/README.md` for local database and Edge Function checks.
- **web build and E2E**: `pnpm packs:build`, `pnpm packs:verify`, `pnpm build`, then `pnpm e2e:web`. See `infra/scripts/README.md` for Chromium setup and the N3 test mode.

## Learnings

- In E2E tests, open `/kanji/tra-cuu` directly; a running kanji quiz does not link to it.
- Tien do page shows 'Bạn chưa có tiến độ nào' for a user with no progress (no 0% figures).
- Edit pack content in `infra/content/n4/`; the frontend loads generated JSON from `/packs`. Supabase stores per-user progress keyed by content IDs.
- Routes are /tu-vung, /kanji, /kanji/tra-cuu, /ngu-phap, /ngu-phap/$patternId, /doc-hieu, /doc-hieu/$passageId and /tien-do (not English paths).
- Supabase limits progress item IDs to 128 characters and quiz totals to 1,000.
- N4 preserves 1,182 vocabulary, 118 kanji, 388 compound and 148 grammar IDs. `pnpm packs:verify` checks the pack against `infra/dataset_n4_minnanihongo/jsonl/`, including all 403 source compound rows.
- Grammar patterns have no quiz questions, so the detail page shows only Cách chia, Ý nghĩa, Cách dùng and Ví dụ.
- Vocabulary page filters by lesson (Bài học) and section (Mục); card counter shows 'n / total'.
- The 3D scene sleeps on study pages 2 s after the camera stops, so any code that changes the scene at rest must call `invalidate()`. Foliage is reselected once per metre of travel (`viewStep.ts`) and exactly at each stop.
- The camera drifts from the walker's pose with scroll on home and list pages (`SCROLL_APPROACH_M`), and with the mouse at home only. Study and exam pages must stay still, so do not add their paths. `liveZRef` stays the walker's position, so shadows and lanterns do not follow the drift. The bough in front comes from `infra/assets/3d/render_home_branch.py`; images outside `assets/backgrounds/` are not precached and break the offline test.
- Petals, leaves, cedar and shrubs come from `infra/assets/3d/build_foliage_sprays.py` (`foliage-sprays.glb`); the tree GLBs only supply wood and shoot placements. Phones expand every spray into one buffer, so check the vertex count of the `*_Lite` levels, not only triangles. After an export, update `asset-manifest.json` and run `node infra/scripts/src/verify-3d-assets.mjs`.
- The 3D scene stays hidden behind the still picture until sky, garden and trees are built and every shader is compiled (`sceneWarmup.ts`). Long setup work belongs in a `Steps` generator that yields, never in `useMemo`. `main` keeps `min-h-screen` so the footer cannot flash while a page loads.
- Stone, paving and lacquer colours live in `stylizedSurface.ts`; grass and hill share `gardenPaletteGLSL`. The sky skips tone mapping so that it meets the fog colour. Judge every colour change by day, at night (`/luyen-de`) and on a phone.

## 3D Scene & Motion Mandatory Rules

- **Mandatory 3D Toolchain:** Every task that creates, edits, or animates the 3D UI, environment, materials, lighting, or camera motion MUST use the full stack: **Three.js + React Three Fiber (`@react-three/fiber`) + Drei (`@react-three/drei`) + Blender MCP + Poly Haven (CC0)**. Do not replace Blender/Poly Haven assets with ad-hoc placeholder primitives when authoring final 3D scenes.
- **Required Skills for 3D Work:** Load and follow `threejs-fundamentals`, `threejs-react-three-fiber`, `threejs-impl-drei`, `r3f-best-practices`, `threejs-materials`, `threejs-lighting`, `threejs-animation`, `threejs-loaders`, `threejs-performance`, and `impeccable`.
- **Single Persistent WebGL2 Shell:** Mount ONE persistent `<ToriiCorridorStage>` outside `AuthProvider`, `OwnerContentProvider`, and `AccountProgress` remount boundaries (e.g., inside `QueryClientProvider` in `main.tsx`) so sign-in/out, email confirmation, and route/level switches never destroy the WebGL2 context. Exclude `/tra-nhanh` (stays pure 2D). Always add `print:hidden` so Kanji writing-sheet `@media print` stays clean.
- **Crisp HTML/CSS Study Content:** Keep all Kanji, Furigana (`<ruby><rt>`), Vietnamese text, flashcards, and controls in flat HTML/CSS (never 3D-tilted or `<Html transform>`).
- **Offline & Tauri CSP Discipline:** Bundle all 3D models, Poly Haven textures, HDRIs, and self-hosted Meshopt/Draco decoders locally under `frontend/public/assets/3d/` (0 external runtime CDN calls). Respect Desktop/Mobile Tauri CSP and Workbox precache size limits (use runtime caching for `assets/3d/**`).
- **60 FPS & Idle Power Guardrails:** Reuse geometry/materials via Drei `<Instances>` / `InstancedMesh` + `<Detailed>` LOD (accepted exception: to stay within the `<= 16` mobile draw-call ceiling, measured `15 / 16`, Torii gates, stone lanterns, and sakura trees use merged single-pass instanced batches plus gate-relative far-tree culling via `nearSakuraCount` instead of splitting into separate `<Detailed>` LOD0/LOD1 draw calls); stop continuous redraw (`frameloop="demand"`) when the camera is stationary and no active effects are running; avoid CSS `backdrop-filter: blur` over live WebGL on Mobile WebView; honor `prefers-reduced-motion` (instant target snap, 0 petals, static SVG fallback).
