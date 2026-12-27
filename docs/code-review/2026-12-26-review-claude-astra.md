# Review chéo Claude và GPT 6.3 Astra: cảnh 3D

Ngày 26/12/2026. Phạm vi: toàn bộ thay đổi chưa commit so với `4ee53ec`, gồm đợt làm mượt và khu vườn cách điệu. OCR xếp 17 file mã vào diện review, cả hai bên đọc đủ 17. Hai bên review độc lập ở vòng 1, sau đó phản biện chéo qua bốn vòng. Astra chốt "ĐỒNG THUẬN: ĐẠT" ở vòng 4.

Công cụ: `open-code-review-delegate`, `graphify` (query, affected), `diagnosing-bugs`, `tdd`. OCR báo `Access is denied` trong sandbox của Codex, nên Astra lấy diff trực tiếp từ Git và chưa áp dụng được bộ quy tắc của OCR.

## Lỗi đã sửa

| Mức | Lỗi | Bên tìm ra | Nguồn gốc |
| --- | --- | --- | --- |
| Cao | Máy chạy 20 fps không tự hạ chất lượng, vì khung lúc nghỉ làm loãng kết quả lúc đi | Astra | Đợt làm mượt |
| Cao | Ở mức không có bóng, cảnh vẽ liên tục, không nghỉ | Astra | Do bản sửa vòng 2 |
| Vừa | Khung dừng ở trang học bị thưa cỏ rồi giữ nguyên như vậy | Claude, qua E2E | Do bản sửa vòng 1 |
| Vừa | Đi ngược có lúc mất chùm lá: 33 trường hợp trên 13 khung hình | Astra | Đợt làm mượt |
| Vừa | Hộp bao cành thiếu tới 7,5 cm, cành có thể mất ở mép màn hình | Claude, Astra đo thêm cây xanh | Khu vườn |
| Vừa | Xoay màn hình khi đang đi làm camera nhảy về cổng 1 trong một khung | Astra | Có từ trước |
| Vừa | Điện thoại nằm ngang vượt trần 275.000 tam giác | Astra | Có từ trước |
| Vừa | Ảnh trời tải trước thất bại thì lần dựng cảnh sau không tải lại | Astra | Đợt làm mượt |
| Nhẹ | Bóng lúc dừng dùng lựa chọn cây của khung trước; đổi cỡ cửa sổ không vẽ lại bóng | Astra | Có từ trước |
| Nhẹ | Ba nhóm cây chọn lại trùng khung ở 30–40 fps | Astra | Đợt làm mượt |
| Nhẹ | Hạ chất lượng oan ở đúng ngưỡng 45 và 26 fps do đồng hồ bị làm tròn | Astra | Lộ ra sau bản sửa vòng 1 |
| Nhẹ | Mã và test của `farTrees` không còn dùng | Astra | Có từ trước |

Test cũng được sửa: test GPU nay dùng chính `WebGLObjects` của three r176; luật ngủ có file E2E riêng `tests/web/torii-sleep.spec.ts` chạy trên GPU thật. Với các lỗi chính, đã thử bỏ bản vá để chắc test đỏ.

## Số đo sau khi sửa

| | Trước đợt làm vườn | Sau review |
| --- | --- | --- |
| Đi bộ, desktop (trung bình 4 lượt) | 62,9 fps | 66,9 fps |
| Đi bộ, điện thoại giả lập (trung bình 4 lượt) | 100 fps | 111 fps |
| Trang học lúc nghỉ | 0 fps | 0 fps |

Tam giác của cây khi điện thoại nằm ngang và đang đi: 176.139 ở bản sửa vòng 1, còn 145.627 ở bản cuối (Astra đo bằng walker thật). Chưa đo trên Android thật.

## Việc để lại

- Bộ nhớ đệm 3D của phiên bản PWA cũ không tự xóa, mỗi bản phát hành để lại vài MB. Có từ trước. Dọn từ trang web có thể xóa nhầm cache của tab khác, nên phải làm trong service worker.
- Test GPU gọi hàm trực tiếp, chưa đi qua callback thật của cảnh. Nếu gỡ lời gọi, lỗi chỉ còn thoáng qua một khung khi đang đi.
- Kéo cửa sổ liên tục trên desktop vẽ lại bóng ở mỗi cỡ. Chưa đo chi phí.
- Khi đi ban đêm, cặp đèn thật chuyển sang cổng kế tiếp ở khoảng 12 m, có thể thấy trụ cổng sáng lên đột ngột. Mới là nghi ngờ, chưa kiểm bằng mắt.
- `motion-scene.spec.ts:147` đòi cảnh hiện trong 15 giây trên WebGL phần mềm. Test này trượt khi chạy cả bộ và đậu khi chạy riêng. Các test tương tự trong file cho 30 giây.

## Kiểm tra cuối

`tsc`, Biome và 1.115 unit test đều đậu. E2E cả bộ: 80 đậu, 18 bỏ qua, 1 trượt là test ở mục trên. Test ngủ chạy trên GPU thật và đậu.
