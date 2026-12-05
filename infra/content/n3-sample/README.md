# Gói mẫu N3 (`infra/content/n3-sample/`)

Đây là **fixture kỹ thuật** dùng để thử nghiệm chuyển cấp độ khi chưa nạp giáo trình JLPT N3 thật. Mỗi bảng chứa hai mục đầu của bản N4 đã đóng băng, giữ nguyên nội dung và thêm tiền tố `n3-` vào mã mục và mã kanji tham chiếu.

## Phân tách với dữ liệu N3 thật (`infra/content/n3/`)

- **`infra/content/n3-sample/` (fixture kỹ thuật):** Chỉ được xuất khi **chưa có** `infra/content/n3/VERSION` và chạy `packs:build` với biến môi trường `EXPERIMENTAL_LEVELS=1`.
- **`infra/content/n3/` (dữ liệu JLPT N3 thật):** Được nhập từ `infra/dataset_n3/jsonl/` bằng lệnh `pnpm --filter @luyen/infra-scripts content:n3` và gắn phiên bản tại `infra/content/n3/VERSION`. Khi tệp `infra/content/n3/VERSION` tồn tại, `packs:build` và `packs:verify` tự động đóng gói và kiểm chuẩn cả `n4` lẫn `n3` (kèm kiểm tra không trùng ID giữa N3 và N4) mà không cần `EXPERIMENTAL_LEVELS=1`.
