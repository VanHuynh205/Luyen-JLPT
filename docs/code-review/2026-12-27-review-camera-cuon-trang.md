# Review camera theo cuộn và cành anh đào

Ngày 27/12/2026. Phạm vi chính: camera trôi theo cuộn ở trang chủ và trang danh sách, cành anh đào ở trang chủ. Phạm vi phụ: toàn bộ nâng cấp 3D chưa commit, vốn đã được review ngày 26/12.

**Người tham gia:** Opus 5.6 High qua Claude Code CLI, GPT-6.3 Astra High qua Codex CLI, và phiên điều phối (Claude) kiểm chứng. Hai bên review độc lập ở vòng 1. Một phiên Opus riêng sửa lỗi, người review không phải người sửa.

**Skill:** `open-code-review-delegate`, `ponytail-review`, `threejs-performance`; người sửa dùng `ponytail`, `tdd`, `verification-before-completion`. OCR báo `Access is denied` trong sandbox của Codex, nên Astra lấy diff trực tiếp từ git.

**Kết quả:** sau năm vòng, cả hai bên đều kết luận không còn lỗi.

## Lỗi đã sửa

| Mức | Lỗi | Bên tìm ra |
| --- | --- | --- |
| Cao | Ảnh cành hoa chưa có trong danh sách cho phép của cổng phát hành, CI và bản phát hành sẽ đỏ | Astra |
| Vừa | Bấm Back về trang chủ đã cuộn: camera đi sai hướng 2,27 m rồi mới quay lại | Astra |
| Vừa | Thanh cổng và dữ liệu qua cổng lệch với camera người dùng thấy | Astra |
| Vừa | Ban đêm, cảnh ngủ khi cây cỏ còn chọn theo kiểu đang đi, thừa khoảng 47.000 tam giác | Cả hai |
| Vừa | Mở một mục từ danh sách đã cuộn: camera lùi 0,8 m, thanh cổng nháy sai | Opus |
| Vừa | Máy chạy 20 fps lúc cuộn không tự hạ chất lượng | Astra |
| Vừa | Back rồi mở ngay mục khác: camera vẫn lùi 0,8 m | Cả hai, vòng 2 |
| Vừa | Danh sách So sánh ngữ pháp kẹt ở vị trí đã trôi, cuộn lên đầu không lùi về | Astra vòng 2 và 4, Opus vòng 3 |
| Vừa | Test chép lại công thức của mã, và chỉ chạy được với một gói dữ liệu | Cả hai, vòng 2 |
| Nhẹ | Mép trái ảnh cành hoa bị cắt thẳng | Astra |
| Nhẹ | Camera nhớ vị trí chuột của lần ghé trước; rê chuột luôn ép vẽ lại | Astra, Opus |
| Nhẹ | Nhận sai máy vẽ bằng phần mềm ở cửa sổ nhỏ; đổi cỡ khung làm chọn sai cây | Astra, Opus |
| Nhẹ | Đổi đích liên tiếp làm camera nhảy; quay đầu sát cổng làm thanh cổng nháy | Opus, Astra, vòng 2 |
| Nhẹ | Test ngoại tuyến bỏ sót 7 GLB; hai test có thể đỏ oan trên máy chậm | Astra, Opus |

Lỗi kẹt ở danh sách So sánh được vá hai lần trước khi tìm ra nguyên nhân gốc: phần giữ chỗ chỉ dành cho trang không trôi theo cuộn. Bản cuối bỏ cả hai miếng vá.

## Phát hiện bị bác

- **Bóng hoa cũ sau khi trôi:** vẽ lại bóng chỉ đổi 0,22% điểm ảnh mặt đường, nhiễu do gió là 0,19%.
- **Back sớm làm camera vượt đích:** không xảy ra trong app thật, vì trình duyệt khôi phục vị trí cuộn trước khi chuyến đi được lập.

## Để lại, cả hai bên đồng ý

- Người học tự cuộn trong khoảng một giây camera đang đi thì camera có thể vượt đích rồi quay lại.
- Rê chuột nhanh ở trang chủ có thể thiếu vài chùm hoa ở xa trong chốc lát. Chưa ai thấy bằng mắt.
- Từ một trang ngữ pháp đã cuộn, sang tab So sánh ở đầu trang thì camera lùi tối đa 2 m về điểm dừng, giống như cuộn lên đầu trang.
- Test `torii-sleep` cần GPU thật nên tự bỏ qua trên CI không có GPU. Phần nối vào vòng khung hình của cảnh chỉ được kiểm ở máy có GPU.
- Chưa đo trên Android thật, bản Tauri và máy chỉ có GPU tích hợp.

## Kiểm tra cuối

`tsc`, Biome và 1.154 unit test đều đậu; cổng phát hành và kiểm tra tài nguyên 3D đạt. E2E cả bộ: 87 đậu, 18 bỏ qua, 1 trượt. Test trượt là `motion-scene.spec.ts:147`, sát ngưỡng 15 giây trên WebGL phần mềm từ trước, chạy riêng thì đậu.

## Dọn dẹp

Đã chuyển vào Thùng rác Windows, tổng khoảng 7,8 GB. Không mục nào được git theo dõi.

| Mục | Vì sao là rác |
| --- | --- |
| `desktop/src-tauri/target`, `mobile/src-tauri/target` | Bộ nhớ đệm biên dịch của Cargo, chỉ có bản debug. Lần build Tauri sau tự tạo lại và sẽ lâu hơn |
| `graphify-out/2026-12-05` đến `2026-12-14` (7 bản) | Bản sao lưu đồ thị cũ. Giữ hai bản mới nhất |
| `infra/assets/3d/trials/style-frames/*.blend` (3 file) | Tạo lại được từ script và `layout.json` cùng thư mục |
| `test-results`, `.wrangler` | Đầu ra tạm và thư mục rỗng |

Không xóa vì chưa chắc:

- `infra/assets/3d/trials/foliage` (284 MB): tài nguyên gốc tải về, có thể cần khi dựng lại cỏ hoặc điện thờ.
- `docs/tong-hop-ke-hoach-luyen-jlpt.zip`: 34 file trùng với `docs/`, nhưng `TONG-HOP-KE-HOACH.md` chỉ có trong file zip.
- 13 ảnh trong `docs/3d-style-frames` không được tài liệu nào nhắc tên.
- 5 component giao diện chưa ai dùng trong `frontend/src/components/ui`: accordion, alert-dialog, scroll-area, separator, tooltip.
- Thư mục `Luyen_JLPTN4-trial-ab` (2,8 GB, nằm ngoài dự án): còn thay đổi chưa commit.
- 30 nhánh git `swarm-*`: 25 nhánh chưa gộp vào `master`.
- `infra/de_jlptn4`, `infra/de_jlptn4_2`, `infra/dataset_n3`: dữ liệu gốc để dựng gói nội dung.
