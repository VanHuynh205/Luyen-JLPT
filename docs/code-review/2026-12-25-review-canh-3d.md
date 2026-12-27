# Review mã nguồn và cảnh 3D, ngày 25/12/2026

Phạm vi: `00fd717..4ee53ec`, từ lúc cảnh Torii vào repo tới bản 0.6.1. Danh sách file lấy bằng Open Code Review (chế độ delegate), quan hệ giữa các module tra bằng graphify. Không sửa mã nguồn trong đợt này.

## Cách đo

Số liệu lấy trên bản web đang chạy, bằng Chrome trên laptop GPU tích hợp AMD Radeon, màn hình 144 Hz, trong lúc máy còn chạy việc khác. Phần "di động" là giả lập 412×915 với CPU chậm 4 lần. Chưa có số đo nào trên điện thoại Android thật.

| Tình huống | Kết quả |
| --- | --- |
| Desktop, mức cao, 1781×915 | 23–27 draw call, khoảng 449.000 tam giác, khung giữa 16–20 ms |
| Desktop, giảm còn 1/4 số pixel | khung giữa từ 16,2 xuống 6,9 ms |
| Di động giả lập, đứng yên | 15 draw call, vẽ khoảng 144 khung/giây liên tục |
| Di động giả lập, đi giữa các cổng | khung giữa 17,8 ms, p95 154,6 ms, 27/193 khung chậm hơn 33 ms |
| Dữ liệu đẩy lên GPU khi đi | khoảng 0,9 MB mỗi khung (di động), 1,9 MB (desktop) |
| Tải lần đầu trên desktop | 6,0 MB tài nguyên 3D, cảnh sẵn sàng sau khoảng 6,7 giây |

Kiểm tra tự động: typecheck và Biome sạch; 161 test cảnh và 919 test frontend còn lại đều đạt; 21 file tài nguyên 3D khớp manifest. Chưa chạy E2E và chưa build bản desktop hay Android.

## Đã sửa ngày 26/12/2026

Các mục 1, 2, 4, 5 và 6 dưới đây đã sửa trong mã. Mục 3 mới sửa một phần. Số đo lấy bằng cùng một kịch bản cho bản cũ và bản mới, trên Chrome với GPU thật của laptop; "di động" vẫn là giả lập CPU chậm 4 lần.

| Đo | Bản cũ | Bản mới |
| --- | --- | --- |
| Di động, đi giữa các cổng: khung vẽ mỗi giây | 26–31 | 95–109 |
| Di động, đi: CPU mỗi khung, p95 | 149–161 ms | 15–20 ms |
| Di động, đi: khung chậm hơn 33 ms | 14–22% | 1–2% |
| Di động, đi: dữ liệu gửi GPU mỗi khung | 1,5–1,7 MB | 0,2–0,3 MB |
| Trang học, đứng yên | 144 khung/giây (di động), 70 (desktop) | 0 |
| Trang chủ, đứng yên | 112 (di động), 59 (desktop) | khoảng 30 |
| Desktop, đi: CPU mỗi khung, giữa | 7,4 ms | 1–2 ms |
| Tải lần đầu, mạng giả lập 20 Mbit/s: đủ đá và ánh sáng | 6,0–9,7 giây | 5,0 giây |
| CPU chậm 4 lần: trang chủ hiện nội dung | 21,7 giây | 2,2 giây |

Cách sửa:

- **Giật (mục 1):** `viewStep.ts` cho phép chọn lại cây và cỏ sau mỗi mét đi thay vì mỗi khung, và ba nhóm được chọn ở các khung khác nhau. Khi đi, tán cây chi tiết không bị ghi lại; khi dừng mới chọn chính xác. Vẫn 16 lượt vẽ trên di động.
- **Vẽ liên tục (mục 2):** ở trang học, gió và cánh hoa dừng 2 giây sau khi camera đứng lại. Trang chủ giữ chuyển động ở khoảng 30 khung/giây.
- **Bóng (mục 4):** vùng bóng và hai đèn đi theo camera, mỗi bước 5 m, và trùng vị trí cũ tại mọi điểm dừng.
- **Tải (mục 5):** đá, cỏ và ánh sáng bắt đầu tải cùng lúc với các model.
- **Nội dung hiện trước (phát hiện thêm):** việc dựng cảnh từng chiếm luồng chính trước khi trang kịp tải bài. Giờ cảnh 3D đợi trang hiện ra, tối đa 4 giây (`ToriiCorridorStage.tsx`).
- **Tự hạ chất lượng (mục 6):** mỗi bậc còn 3D đều giảm việc cho GPU. Khi đi dưới 45 khung/giây thì giảm hiệu ứng; chỉ bỏ 3D khi dưới 26.
- **Shader mặt đất (mục 3):** bản nhẹ giờ được dùng từ bậc hạ đầu tiên. Mức mặc định trên di động chưa đổi, vì chưa đo được lợi ích trên Android thật.

Trong lúc sửa còn lộ thêm một lỗi có sẵn: three.js r176 bỏ qua việc cập nhật vị trí cây ở khung ngay sau lượt vẽ bóng, làm cành hoa có thể sai một khung. Đã sửa và có test E2E.

## Lỗi mức cao

**1. Giật khi đi giữa các cổng do CPU dựng lại cây cỏ mỗi khung.**
`ToriiCorridorScene.tsx:2650` duyệt lại toàn bộ cành mỗi khi camera nhúc nhích. Sau đó `select()` (dòng 2065) xét từng tam giác thân cây rồi ghi lại index buffer, còn `write()` (dòng 1993) tính lại mọi đỉnh của tán cây gần nhất mỗi lần cây gần nhất thay đổi. Cỏ và hoa có vòng lặp tương tự ở `springGardenBatch.ts:332`. Trong 7,5 giây lấy mẫu CPU, riêng phần cây chiếm khoảng 3,2 giây. Mã làm vậy để giữ trần 16 draw call, nên số draw call đẹp nhưng chuyển động lại giật.
Hướng sửa: chia cây cỏ thành các cụm tĩnh theo từng đoạn 10 m, bật/tắt cả cụm, không ghi lại buffer khi đi. Nới trần draw call rồi đo lại.

**2. Cảnh không bao giờ nghỉ, kể cả khi người học đang đọc.**
Ban ngày `advanceWind()` (`springWind.ts`) luôn trả về `true`, nên vòng `frameloop="demand"` vẽ liên tục theo tần số màn hình. Hàm tạm dừng khi học `setToriiPetalsStudyPaused` (`SakuraPetals.tsx:30`) không được gọi ở đâu trong mã chạy. Trên máy 120–144 Hz, điện thoại sẽ nóng và tốn pin dù phần lớn cảnh bị thẻ học che. Chỉ số `renderedFramesWhenIdle` vẫn báo 0 vì nó chỉ đếm khung khi vòng vẽ đã dừng.
Hướng sửa: giới hạn 30 khung/giây khi đứng yên, dừng hẳn sau vài giây ở trang học.

**3. Shader mặt đất quá nặng cho di động.**
`ToriiCorridorScene.tsx:1519` đọc texture khoảng 13 lần cho mỗi điểm ảnh. Bản nhẹ `fastMaterial` chỉ dùng cho mức `eco`, mà `eco` lại tắt WebGL (`qualityTier.ts:73`), nên bản nhẹ không bao giờ chạy. Phép thử giảm số pixel cho thấy GPU nghẽn chủ yếu ở khâu tô điểm ảnh.
Hướng sửa: bake các lớp cỏ, rêu, đất thành một texture và dùng cho di động.

## Lỗi mức trung bình

**4. Bóng đổ biến mất ngay khi bắt đầu đi.** `ToriiAtmosphere.tsx:369` đặt vùng bóng quanh cổng đích, và `ToriiCorridorScene.tsx:3369` bake lại ngay lúc bấm. Hai ảnh chụp cách nhau 0,5 m cho thấy bóng cổng trên đường mất hẳn. Bake sẵn bóng vào lightmap sẽ hết lỗi này.

**5. Tài nguyên 3D tải nối đuôi.** Texture đá chỉ bắt đầu sau khi xong GLB, HDR chỉ bắt đầu sau khi cảnh đã dựng (giây 9,9 trong lần đo). Nên tải trước cả ba nhóm cùng lúc.

**6. Cơ chế tự hạ chất lượng phản ứng chậm.** Trên di động, bậc 0 sang bậc 1 chỉ đổi cờ `farTrees`, mà cảnh không đọc cờ này. Ngưỡng hạ là ít nhất 8/10 mẫu dưới 26 khung/giây (`toriiTelemetry.ts:317-368`; cửa sổ dưới 10 khung/giây kéo dài từ 500 ms được tính hai mẫu). Máy khựng rất nặng được hạ khá nhanh, còn máy chạy đều 30–45 khung/giây hoặc chỉ giật từng đợt ngắn thì không được giảm tải.

**7. Không có kiểm thử 3D trên app thật.** Smoke test Windows chạy với `--disable-webgl`; Playwright dùng SwiftShader và `reducedMotion: "reduce"`. Lỗi hình hoặc tốc độ trên WebView2 và Android WebView sẽ không bị CI chặn.

**8. "Tiết kiệm pin" không còn 3D.** Mức `eco` có `allowWebGL: false`, tức cũng là ảnh nền như "Tĩnh 2D". Người dùng chưa có lựa chọn 3D nhẹ.

**9. Gói bài học `personal-study` đang mở công khai.** `/packs/index.json` trên bản web trả về `"profile": "personal-study"` mà không cần đăng nhập, trong khi NOTICE ghi các mục ngoài `public-open` chỉ dùng cho cấu hình cục bộ. Đây là quyết định của chủ dự án; nếu không chủ ý thì nên đặt sau đăng nhập.

## Lỗi mức thấp

- Đồng bộ tiến độ: ẩn app trong vòng 0,4 giây sau khi trả lời sẽ hủy lượt đẩy đang chờ (`core/sync/index.ts`, `handleVisibilityChange`). Dữ liệu vẫn còn trên máy nhưng chỉ lên máy chủ khi mở lại app.
- File GLB và texture không có hash trong tên và trả về `max-age=0`. Service worker đã che phần lớn tác động này.
- `ToriiCorridorScene.tsx` dài 4.113 dòng và còn mang công cụ soi vật liệu (`torii:inspect`) trong bản chạy thật.

Không thấy lỗi bảo mật nghiêm trọng trong phần đã đọc. CSP chỉ nới thêm `blob:` cho ảnh và kết nối. Luồng đăng nhập, khóa phiên bản đề thi và cập nhật app có xử lý lỗi hợp lý.

## Độ phủ

Tổng 153 file: đọc hết 60, đọc một phần 5 (`ToriiCorridorScene`, `SakuraPetals`, `cameraRig`, `springWind`, `toriiTelemetry`), chỉ rà các dòng logic thay đổi ở 69 file trang, component và script, bỏ qua 19. Phần bỏ qua gồm 10 file phụ của cảnh, 4 script Python dựng asset, `index.css`, manifest và 3 file test. Độ phủ đọc kỹ là 39%, tính cả rà nhanh là 88%.
