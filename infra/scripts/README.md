# Đóng gói nội dung

Pipeline hỗ trợ hai cấu hình đóng gói tách biệt:

- **`public-open` (mặc định cho CI, web deploy và release công khai):** Chạy `pnpm packs:build` rồi `pnpm packs:verify`. Đóng gói duy nhất hai bộ mẫu mở tự soạn từ `infra/content/n4-open-sample/` và `infra/content/n3-open-sample/` (tiền tố ID `open-n4-*` / `open-n3-*`), ghi gói vào `infra/packs/` và chép sang `frontend/public/packs/`, đồng thời dọn sạch mọi tàn dư của `personal-study` (phiên bản cá nhân cũ, `n4/exams/`, tệp `.tar` cá nhân). Hai thư mục đầu ra không lưu trong Git.
- **`personal-study` (chỉ bật cục bộ, bị chặn cứng khi `CI=true`, `CI=1` hoặc `GITHUB_ACTIONS=true`):** Chạy `pnpm packs:build:personal` rồi `pnpm packs:verify:personal` (hoặc đặt `PACK_PROFILE=personal-study`). Đóng gói và kiểm chứng đầy đủ N4 Minna (`infra/content/n4/` + `infra/dataset_n4_minnanihongo/jsonl/`), 9 đề thi N4 (`719` câu trong `infra/dataset_n4_exams/`) và N3 nội bộ (`infra/content/n3/` + `infra/dataset_n3/jsonl/`).

`infra/content/n4/` là nguồn cho chín bảng N4 ở chế độ `personal-study`. Năm bảng từ vựng, kanji, từ ghép, ngữ pháp và đọc hiểu được chỉnh trực tiếp ở đây. Lệnh `pnpm --filter @luyen/infra-scripts content:n4` tạo lại bốn bảng so sánh, chia từ, kính ngữ và cặp động từ từ JSONL.

Lệnh `verify` so các bảng với nguồn hiện tại, kiểm tra cả hai bản gói, mã mục, chữ ký `profile` và chỉ mục mở rộng (`extensions-index.json`). Mã thoát là 1 khi có lỗi. Khi đổi dữ liệu của một phiên bản đã xuất bản cùng profile, cần tăng `VERSION` để thiết bị đã lưu gói biết cần cập nhật.

Trên CI sạch, có thể truyền thư mục chứa manifest của lần phát hành trước: `pnpm --filter @luyen/infra-scripts packs:verify <previous-n4-pack-dir>`. Lệnh này kiểm thêm mã mục bị xóa và phát hiện hai bộ dữ liệu dùng chung một phiên bản.

## Kiểm toán cổng `public-open` trước khi công khai nhánh/tag

Chạy `pnpm packs:gate:public-open` sau khi build để kiểm tra fail-closed toàn bộ workspace và các thư mục đầu ra (`frontend/public`, `infra/packs`, `frontend/dist`). Trước lần chia sẻ công khai đầu tiên, chạy thêm lệnh quét lịch sử Git trên chính nhánh hoặc tag sắp phát hành để chắc chắn không còn sót tệp dữ liệu cá nhân trong lịch sử commit:

```powershell
pnpm packs:gate:public-open --check-history <ref>
```

Ví dụ: `pnpm packs:gate:public-open --check-history origin/master` hoặc truyền trực tiếp tên tag phát hành (như `v0.4.0`).

## Luồng dựng cục bộ `personal-study` trên Windows PowerShell 5.1

Lưu ý: `pnpm build` và `pnpm --filter @luyen/frontend dev` tự gọi lại `packs:build`. Nếu không đặt biến môi trường `PACK_PROFILE=personal-study`, các lệnh đó sẽ dựng lại gói về `public-open`. Khi muốn build hoặc chạy thử `personal-study` cục bộ, đặt `$env:PACK_PROFILE` trong khối `try / finally` để luôn khôi phục môi trường và gói về `public-open`:

```powershell
$prevProfile = $env:PACK_PROFILE
try {
  $env:PACK_PROFILE = "personal-study"
  pnpm packs:build:personal
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  pnpm packs:verify:personal
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  pnpm build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  $env:PACK_PROFILE = "public-open"
  pnpm packs:build
  pnpm packs:verify
  $env:PACK_PROFILE = $prevProfile
}
```

Lưu ý: khối `finally` trên chỉ khôi phục `infra/packs/` và `frontend/public/packs/` về `public-open`; thư mục `frontend/dist/` vẫn giữ bản build `personal-study` cho tới khi bạn chạy lại `pnpm build` dưới profile `public-open`.

## Nguồn gói cho frontend

Trước khi build frontend từ checkout sạch, chạy `pnpm packs:build` như trên để có gói dự phòng tại `/packs`. Adapter mặc định dùng chính thư mục này. Để kiểm tra bản cập nhật từ nguồn khác, đặt `VITE_CONTENT_INDEX_URL` khi build, trỏ tới thư mục gói hoặc tệp `index.json` của nguồn đó. Phục vụ qua HTTPS (localhost khi phát triển) để trình duyệt dùng được Web Crypto; nếu nguồn khác origin, cho phép frontend đọc cả index, manifest và các bảng qua CORS.

Adapter chỉ ghi phiên bản mới vào IndexedDB sau khi cả 9 bảng đạt kiểm tra SHA-256, schema và khớp `profile`. Khi chuyển từ `personal-study` sang `public-open` trên cùng origin, cache gói cũ bị xóa mà vẫn giữ nguyên tiến độ học và SRS của tài khoản.

## Kiểm tra web cục bộ

Chạy `pnpm exec playwright install chromium` một lần. Sau `pnpm packs:build`, `pnpm packs:verify` và `pnpm build`, chạy `pnpm e2e:web`. Bộ test tự khởi động Vite preview trên `127.0.0.1:4174` và kiểm tra bộ gói `public-open` mặc định. Bộ test hai tài khoản cần Supabase local; xem kế hoạch Epic 2.

Để chạy bộ kiểm tra web trên gói `personal-study`, đặt `$env:PACK_PROFILE = "personal-study"` cho cả bước `packs:build:personal`, `pnpm build` và `pnpm e2e:web`, sau đó khôi phục về `public-open` trong khối `finally`.
