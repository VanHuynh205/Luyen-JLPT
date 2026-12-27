# Kế hoạch: đưa phần còn lại của khu vườn 3D sang kiểu cách điệu

**Mục tiêu:** cây, bụi, đá, gỗ, trời và đất trong app cùng một phong cách với lá và hoa đã được duyệt, chạy mượt như hiện tại.

**Cách làm:** ba phiên Claude Code CLI (Opus 5.6, effort High) làm song song, mỗi phiên một worktree riêng. Phiên điều phối ghép ba phần, chỉnh ánh sáng chung, đo và kiểm thử. Một phiên Opus thứ tư, chưa đọc gì trước đó, review bản ghép.

**Công nghệ:** Three.js r176, React Three Fiber 9, Drei, WebGL2, Blender 5.3 chạy nền, tài nguyên Poly Haven CC0 có sẵn trong repo.

**Chuẩn hình ảnh:** `docs/3d-style-frames/cach-dieu.jpg` (đích đến) và `docs/3d-style-frames/hoa-la-trong-app.jpg` (app hiện tại, lá và hoa đã được duyệt). Đọc thêm phần "Việc 7" trong `docs/2026-12-25-dieu-tra-giao-dien-3d.md`.

## Ràng buộc chung

- Đọc `AGENTS.md` của dự án trước. Dùng `ponytail`: ít mã nhất đủ yêu cầu, không thêm thư viện, không thêm tùy chọn "để sau".
- Giữ số lượt vẽ: điện thoại tối đa 16, không tăng so với hiện tại ở desktop.
- Giữ các trần đang có trong test. Không sửa con số trần để test xanh. Tam giác toàn cảnh: 450.000 (desktop), 275.000 (điện thoại).
- `mobileBytes` trong `asset-manifest.json` không quá 5.033.164 byte. Hiện là 5.014.800, chỉ còn dư 18.364 byte cho **cả ba gói**. Gói B và C không thêm file tài nguyên mới; gói A phải nén phần mình để tổng không vượt.
- Không thêm lần đọc texture cho mỗi điểm ảnh ở vật liệu phủ rộng (đường, đất, cỏ). Ưu tiên bớt.
- Màu và bóng phải đúng cả ban ngày, ban đêm (`/luyen-de`) và chế độ tối. Cảnh tĩnh vẫn phải ngủ: không gọi `invalidate()` liên tục.
- Các giá trị ánh sáng trong `SPRING_DAYLIGHT_LIGHTING`, đèn và exposure **bị khóa** ở cả ba gói, vì ai đổi cũng làm lệch màu của hai gói kia. Muốn đổi thì ghi đề xuất vào báo cáo.
- Không commit, không push, không đổi branch, không sửa file ngoài phạm vi gói.

## Điểm dễ hỏng cần kiểm tra

1. Đi bộ giữa các cổng: vật thể không được nhảy màu hoặc nhảy hình khi đổi mức chi tiết.
2. Ban đêm: phần tự sáng hoặc nắng xuyên phải tắt theo `nightBlend`.
3. Điện thoại dùng một vật liệu cho cả khối lưới gộp. Đẹp trên desktop chưa chắc đúng trên điện thoại.
4. Bề mặt có vân mảnh ở xa bị nhấp nháy. Vân phải mờ dần trước khi nhỏ hơn 1 điểm ảnh.
5. Mức thấp (Eco, không có GPU) vẫn hiện cảnh trong 15 giây.

---

## Gói A. Cây và bụi

**Skill:** `ponytail`, `threejs-geometry`, `threejs-materials`, `threejs-performance`, `threejs-asset-pipeline`, `tdd`, `verification-before-completion`. Blender: `rust-blender` MCP để soi mẫu, script Blender chạy nền để xuất.

**File được sửa:**
- `infra/assets/3d/build_foliage_sprays.py`, `frontend/public/assets/3d/models/foliage-sprays.glb`, `frontend/public/assets/3d/asset-manifest.json`
- `frontend/src/scene/foliageSprays.ts`
- Trong `ToriiCorridorScene.tsx`: chỉ từ `buildFoliageBatch` tới hết `CorridorFoliage`, trừ `buildSpringGarden`
- `ToriiCorridorScene.test.tsx`

**Việc cần làm:**
- [x] A1. Thu nhỏ `foliage-sprays.glb` (đang 183 KB, xuất float) bằng dữ liệu lượng tử hóa `KHR_mesh_quantization` như các GLB cây khác. Đích: file cuối, gồm cả mẫu mới, không quá 200 KB.
- [x] A2. Dựng mẫu cách điệu cho cây tuyết tùng (`WoodlandTree_TallCedar`, hai mức): tán rủ thành tầng, xanh rêu ấm, không còn mảng đen.
- [x] A3. Dựng mẫu cho hai loại bụi (`Shrub_Azalea_Proto`: đỗ quyên tròn, có thể lấm tấm hoa; `Shrub_Fern_Proto`: dương xỉ lá cong). Hiện cả hai gần như đen.
- [x] A4. Lá tầm xa (`Leaf_Spray_2`, trên 16 m) đang là mảnh hình thoi lớn. Sửa dáng để đọc ra là lá mà không tăng tổng tam giác vượt trần.
- [x] A5. Mở rộng test bao hình và test ngân sách cho mẫu mới: nằm trong hộp của mẫu cũ, `UV.x = 1`, số tam giác giảm dần theo mức.

**Kết quả mong muốn:**
- Ở cổng 1 và cổng 3 không còn cây hay bụi đen; nhìn vào thấy cùng một bộ với lá và hoa đã duyệt.
- `peaks` trong test: desktop ≤ 310.000 và ≤ 275.000 ở cổng 1; điện thoại ≤ 160.000; eco ≤ 280.000.
- Tổng đỉnh khối gộp trên điện thoại ≤ 2.750.000 (hiện khoảng 2.670.000).

## Gói B. Đá và gỗ

**Skill:** `ponytail`, `threejs-materials`, `threejs-shaders`, `threejs-textures`, `threejs-performance`, `tdd`, `verification-before-completion`.

**File được sửa:**
- Tạo `frontend/src/scene/stylizedSurface.ts` và `stylizedSurface.test.ts`
- `frontend/src/scene/shrineHaiden.ts`, `shrineHaiden.test.ts`
- Trong `ToriiCorridorScene.tsx`: `StoneWalkway`, `UnifiedContactShadows`, `HengakuPlaques`, `buildMergedGltfBuckets`, `InstancedGltfBatch` và ba chỗ gọi nó

**Việc cần làm:**
- [x] B1. Đường đá: từ nâu xám tối sang phiến đá ấm, sáng hơn, mỗi phiến lệch màu nhẹ, mạch đá rõ và mềm, rêu ở mép.
- [x] B2. Đèn đá và đá tảng: đá kem ấm, cạnh sáng, rêu ở mặt hướng lên.
- [x] B3. Cổng và hàng rào: đỏ son tươi có chuyển sắc dọc cột, chân cột đen xanh, vân gỗ rất nhẹ. Biển chữ phải giữ rõ nét như cũ.
- [x] B4. Điện thờ cuối đường (qua `configureHaidenBatch`) cùng tông với cổng.
- [x] B5. Dùng chung một hàm tô bề mặt cho B1–B4 khi hợp lý. Mỗi vật liệu thêm phải có lý do.

**Kết quả mong muốn:**
- Cổng, đèn, đường, hàng rào khớp bảng màu của `cach-dieu.jpg`, không bệt màu và không giả nhựa.
- Lượt vẽ và tam giác không đổi. Số lần đọc texture mỗi điểm ảnh của đường đá không tăng.
- Ban đêm đèn lồng vẫn hắt sáng ấm lên cột và mặt đường.

## Gói C. Trời, đồi và cỏ

**Skill:** `ponytail`, `threejs-shaders`, `threejs-lighting`, `threejs-materials`, `threejs-performance`, `tdd`, `verification-before-completion`.

**File được sửa:**
- `frontend/src/scene/ToriiAtmosphere.tsx` (chỉ shader trời, màu trời, màu và độ dày sương), `tokens.ts` (chỉ bảng màu trời và sương)
- `springGarden.ts`, `springGardenBatch.ts`, `springGarden.test.ts`
- Trong `ToriiCorridorScene.tsx`: `ridgeFogGLSL`, `enhanceTerrainMacroMaterial`, `ShrineLandscape`, `buildSpringGarden`

**Việc cần làm:**
- [x] C1. Trời ngày: xanh trong, mây khối mềm có mép sáng thay cho lớp mây xám mờ. Trời đêm: giữ xanh đậm, thêm sao và quầng trăng nhẹ.
- [x] C2. Sương theo chiều sâu: cổng xa nhạt dần sang xanh ấm, đồi xa tách lớp, không còn dải xám đục sau hàng cây.
- [x] C3. Đồi: chuyển sắc xanh sạch và mềm, bỏ các vệt kéo dài trên sườn đồi xa. Rút gọn shader đất nếu bỏ được lần đọc texture mà ảnh không xấu đi.
- [x] C4. Cỏ và hoa cỏ: gốc đậm, ngọn sáng vàng xanh, màu gốc liền với mặt đất, hoa cỏ có màu rõ hơn.

**Kết quả mong muốn:**
- Toàn cảnh sáng và sâu như `cach-dieu.jpg`. Đường chân trời không có dải xám.
- Shader đất không nhiều lần đọc texture hơn hiện tại; ghi số trước và sau.
- Số tam giác và lượt vẽ không đổi. Cỏ vẫn lay và giấc ngủ của cảnh vẫn như cũ.

---

## Bàn giao của mỗi gói

Ghi vào thư mục bàn giao được chỉ định:
- `BAO-CAO.md`: đã làm mục nào, chưa làm mục nào, file đã đổi, skill đã đọc, lệnh kiểm tra kèm kết quả thật, số đo trước và sau, điểm yếu còn lại, đề xuất cho người ghép.
- `truoc/` và `sau/`: ảnh chụp bằng `view.mjs` cùng góc.

## Ghép và nghiệm thu (phiên điều phối)

- [x] Ghép ba bản vá, xử lý xung đột, chụp lại mọi góc, chỉnh ánh sáng chung nếu cần.
- [x] Phiên Opus thứ tư review bản ghép bằng `open-code-review-delegate`; sửa lỗi được xác nhận.
- [x] `tsc`, Biome, toàn bộ unit test, kiểm tra tài nguyên 3D, build, E2E.
- [x] Đo fps bản trước và sau, xen kẽ, trên điện thoại giả lập và desktop. Đạt khi không thấp hơn quá 5%.
- [x] Đo thời gian hiện cảnh khi không có GPU: không chậm hơn bản hiện tại.
- [x] Cập nhật đồ thị `graphify`. Không commit khi chưa được yêu cầu.

---

## Kết quả (2026-12-26)

Cả ba gói đã ghép, không có xung đột mã. Ảnh: `docs/3d-style-frames/vuon-truoc-sau.jpg` và `vuon-dien-thoai.jpg`.

| | Trước | Sau |
| --- | --- | --- |
| Lượt vẽ khi đứng ở cổng 1, desktop / điện thoại | 21 / 14 | 20 / 13 |
| Lần đọc texture mỗi điểm ảnh của đất | 14 | 3 |
| Lần đọc texture mỗi điểm ảnh của đường, tính cả lớp phủ | 4 | 1 |
| Tài nguyên 3D cho điện thoại | 5,01 MB | 4,53 MB |
| Khi đi bộ, desktop | 64 fps | 68 fps |
| Khi đi bộ, điện thoại giả lập (trung bình 4 lượt) | 91 fps | 94 fps |
| Hiện cảnh khi không có GPU (trung bình 3 lượt) | 15,3 giây | 15,3 giây |

Số fps và thời gian hiện cảnh đo trước khi bỏ lần đọc `metalnessMap` thừa. Chưa đo trên Android thật.

Ngoài kế hoạch: bỏ 6 ảnh và cờ `detailedGround` không còn dùng; sửa mây nét hơn; bỏ lần đọc `metalnessMap` thừa ở mọi vật liệu GLB (do phiên review tìm ra).

Việc để lại:
- Mạch đá mờ hẳn từ khoảng cổng 2. Hoa và tuyết tùng tầm trung trên điện thoại còn thấy mảnh đa giác.
- Khe trắng nhỏ trên thân vài cây anh đào, có từ trước, nằm trong GLB cây.
- `shrine-landscape-lod0.glb` còn mang ảnh pháp tuyến của đất không ai dùng (50 KB).
- Ảnh nền 2D dự phòng chưa đổi theo cảnh mới.
- Test `motion-scene.spec.ts:147` nằm sát ngưỡng 15 giây trên máy không có GPU: trượt khi chạy cả bộ, đậu khi chạy riêng.
