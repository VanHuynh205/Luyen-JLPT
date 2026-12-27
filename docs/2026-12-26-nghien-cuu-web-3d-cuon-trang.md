# Nghiên cứu: web 3D kể chuyện theo cuộn trang

Ngày 26/12/2026. Nguồn: hai video TikTok của @webloved (tên hiển thị "weblove") và thư viện threeui.com. Tài liệu này nối tiếp [báo cáo điều tra giao diện 3D](2026-12-25-dieu-tra-giao-dien-3d.md) và [kế hoạch vườn cách điệu](2026-12-26-ke-hoach-vuon-cach-dieu.md).

**Nhãn:** [THẤY] nhìn được trong video hoặc đọc được trong mã. [TÁC GIẢ NÓI] lấy từ mô tả video, chưa kiểm chứng. [SUY LUẬN] đánh giá của người viết.

## 1. Kết luận

1. Cả hai video thuộc cùng một loại: trang web điện ảnh điều khiển bằng cuộn trang. Người dùng cuộn thì camera, vật thể và chữ chạy theo một kịch bản. Tên thường gặp là "scroll-driven 3D" hoặc "scrollytelling".
2. Phần đẹp đến chủ yếu từ đạo diễn: một vật chính, mỗi đoạn một ý, ánh sáng đổi theo chương, chữ rất ngắn. Số đa giác không phải yếu tố chính.
3. Nhiều phần trông như 3D thật ra là ảnh phẳng xếp lớp. Tác giả nói thẳng điều này về các tảng đá trong video BRUMA.
4. App của mình đã có phần khó nhất: một không gian liên tục với camera đi qua 10 cổng. Phần còn thiếu là lớp tiền cảnh, camera phản ứng khi cuộn trang chủ và nhịp dàn cảnh lúc tới cổng.
5. ThreeUI đáng đọc để học, không nên cài vào app. Mã Pro không được đưa vào repo này vì repo đang công khai trên GitHub.

## 2. Video 1: BRUMA, trang bán một thiết bị cầm tay (22 giây)

Link: https://www.tiktok.com/@webloved/video/7720716433621077270

| Giây | Trên màn hình | Kỹ thuật |
| --- | --- | --- |
| 0–2 | Nét sáng cam khắc chữ BRUMA lên phiến đá, số đếm chạy tới 100, phần đá thừa vỡ rơi xuống | Màn hình chờ là cảnh mở đầu |
| 2–4 | Vách đá, sương, đá bay. Thiết bị xoay từ dưới lên, đứng trước chữ | Xếp lớp: nền, chữ, vật chính, đá gần |
| 3–4 | Cuộn xuống thì các chữ cái tách sang hai bên | Chữ là đạo cụ trong cảnh |
| 4,5–6 | Thiết bị nằm ngang, tách thành các bộ phận có nhãn | Exploded view theo tiến độ cuộn |
| 6–9 | Phóng vào mạch, linh kiện bay về chỗ, rồi thiết bị ráp lại | Đi vào chi tiết rồi quay ra |
| 10–12,5 | Nền đá đen chuyển sang hoa hồng, rồi rêu xanh | Mảng màu loang ra từ vật chính, mép như khói |
| 13–14 | Kính tròn đi theo chuột, soi thấy bên trong vỏ | Hai lớp hình và một mặt nạ tròn |
| 14–18 | Nền trắng, khung tròn cận cảnh, con số "53 g" rất lớn, bảng chọn | Đoạn nghỉ, đọc như trang thường |
| 18–22 | Ba thế giới đứng cạnh nhau qua đường cong, phần hỏi đáp, cảnh mở đầu lặp lại với màu hồng | Kết thúc khớp với mở đầu |

**3D thật hay ảnh?**

- [TÁC GIẢ NÓI] Đá bay là ảnh phẳng. Mỗi viên có độ sâu 0,2–1 và dịch theo chuột tối đa 40 px nhân độ sâu. Logo vỡ dùng `clip-path`. Đường mạch là SVG chạy `stroke-dashoffset`.
- [THẤY] Thiết bị đổi phối cảnh và vệt sáng khi xoay (giây 2,5 và 4,5).
- [SUY LUẬN] Vì vậy thiết bị là mô hình 3D chạy trực tiếp hoặc chuỗi ảnh render sẵn. Video quay màn hình không đủ để phân biệt.

Mô tả và video lệch nhau ở hai chỗ. Mô tả nói các mảnh logo bay vào và khớp lại, còn video cho thấy phần đá thừa rơi ra. Mô tả nói bấm để đổi màu, còn trong video màu đổi khi cuộn. Nên coi mô tả là gợi ý, không phải tài liệu kỹ thuật.

## 3. Video 2: ÁPICE, phòng trưng bày xe (42 giây)

Link: https://www.tiktok.com/@webloved/video/7722161548629789974

| Giây | Trên màn hình | Kỹ thuật |
| --- | --- | --- |
| 0–8 | Mỗi xe một căn phòng có màu riêng. Xe trượt vào, tên xe trồi lên từ sàn, logo lên sau cùng | Dàn cảnh lệch nhịp; bộ chọn là sơ đồ cần số chữ H |
| 8,5–9 | Đèn phòng tắt, chỉ còn đèn pha, rồi các vòng đèn đường hầm bật lần lượt | Đổi cảnh bằng ánh sáng, không cắt hình |
| 9–20 | Camera đi quanh xe: mặt trước, đèn, thân, bánh, động cơ, đuôi | Mỗi điểm dừng một chi tiết và một câu ngắn |
| 20–25 | Xe chạy trong hầm, đồng hồ tốc độ quay theo | Tiến độ cuộn thành đồng hồ tốc độ |
| 25–32 | Ra khỏi hầm, camera lên cao nhìn thẳng xuống, dừng trước tòa nhà | Một đường camera liền mạch |
| 32–37 | Camera hạ xuống, đi qua cửa kính, vào phòng trưng bày | Hết phần cuộn, người dùng được tự nhìn quanh |
| 37–42 | Bấm vào xe thì camera tới gần và bảng thông số hiện ra | 3D làm menu, chữ vẫn là HTML phẳng |

- [THẤY] Màn hình ghi "Move the cursor or drag to look around", và góc nhìn đổi theo con trỏ.
- [SUY LUẬN] Phòng trưng bày rất có khả năng là 3D thời gian thực, vì góc nhìn do người dùng quyết định. Sàn bóng có phản chiếu mờ, đây là một trong những hiệu ứng đắt nhất với máy yếu.
- [TÁC GIẢ NÓI] Trang được làm với Claude và mất nhiều giờ thử. Prompt đầy đủ nằm trong khóa học của tác giả, nên không có mã để kiểm tra. Tìm kiếm web cũng không ra địa chỉ hai trang này.

## 4. ThreeUI

### 4.1. Thư viện và giấy phép

ThreeUI do Meng To làm. Ngày 26/12/2026 trang ghi 871 mục, trong đó 642 thiết kế và biến thể Pro. [Bản cộng đồng trên GitHub](https://github.com/MengTo/threeui) có khoảng 7.900 sao, dùng giấy phép MIT và ghi 164 kết quả miễn phí. [Giá Pro](https://threeui.com/pricing) là 199 USD một năm hoặc 299 USD một lần. [MCP](https://threeui.com/mcp) chỉ dành cho Pro.

**Lưu ý:** [điều khoản](https://threeui.com/terms) cấm công bố mã Pro hoặc để người khác lấy lại được. Repo `VanHuynh205/Luyen-JLPT` đang công khai, nên đưa mã Pro vào đây là vi phạm. Phần MIT thì dùng được, miễn là giữ thông báo bản quyền.

### 4.2. Các mục gần với app

| Mục | Loại | Đáng học |
| --- | --- | --- |
| [Kage](https://threeui.com/landing-pages/kage-landing-page) | Miễn phí | Cổng torii, chùa, trăng đỏ. Camera theo cuộn, tiền cảnh 2,5D |
| Temple Night, Japanese Tower | Miễn phí | Cảnh đền tách riêng khỏi trang |
| [Hanami](https://threeui.com/landing-pages/hanami-landing-page) | Pro | Hoa mờ ở tiền cảnh, một bông hoa trên bục, mép giấy xé |
| [Kamiwada](https://threeui.com/landing-pages/kyoto-tea-loft) | Pro | Sáu chương với tiêu cự và giờ trong ngày khác nhau |
| [Sakura River Valley](https://threeui.com/three-js/sakura-river-valley) | Pro | Thung lũng có sông, đền, ngày và đêm |
| [Momiji Creek](https://threeui.com/three-js/momiji-creek) | Pro | Phản chiếu suối, đổi ống kính, tổng 4,06 MB |
| [Book of Japan](https://threeui.com/three-js/book-of-tea) | Pro | Sách lật trang bằng shader |

Các mục Pro chỉ được xem qua trang giới thiệu và bản chạy công khai. Mã của chúng không được đọc.

### 4.3. Kage được làm thế nào

Phần này đọc từ `public/landing-pages/kage.html`, commit `68802d5`.

**Dựng hình.** Không có file mô hình nào. Đền, cổng, đèn và cây ghép từ khối hộp, trụ và mặt phẳng. Vân gỗ, đá, ngói và mặt trăng được vẽ bằng Canvas lúc tải trang.

**Camera.** Sáu điểm dừng, mỗi điểm có vị trí, điểm nhìn và góc mở (36–48 độ). Hai đường cong Catmull-Rom nối chúng lại. Vị trí cuộn đi qua một bộ giảm chấn không phụ thuộc tốc độ khung, nhờ vậy camera có quán tính. Chuột chỉ làm camera lệch tối đa 0,62 m ngang và 0,34 m dọc. Màn hình dọc thì camera tự lùi lại và mở rộng góc.

**Tiền cảnh.** Mười ảnh WebP trong suốt (84–352 KB) gồm cành anh đào, thông, cỏ, tường và đèn đá, đặt bằng HTML phía trên canvas. Mỗi chương gọi một nhóm ảnh vào từ mép màn hình.

**Hiệu năng.** Giới hạn DPR 1,8 trên máy bàn và 1,4 trên thiết bị cảm ứng. Khi khung trung bình vượt 23 ms, trang tự giảm độ phân giải theo từng nấc, thấp nhất 55%, và tăng lại khi dưới 13,8 ms. Bóng đổ chỉ tính một lần rồi giữ nguyên.

**Điểm không hợp với app.** Trang dùng Three.js r149 dạng script toàn cục, còn app dùng r176 với React Three Fiber. Kage vẽ lại liên tục khi tab đang mở, còn cảnh của app phải ngủ ở trang học sau 2 giây.

Quét cả mã cộng đồng: 0 file dùng `@react-three`, 0 file dùng `GLTFLoader`, 39 file nhắc tới GSAP, 59 file nhắc tới `prefers-reduced-motion`. Thư viện này gồm các trang độc lập, không phải bộ component R3F lắp sẵn.

## 5. Công thức chung của loại giao diện này

1. **Một trục tiến độ.** Vị trí cuộn thành một số từ 0 đến 1. Camera, ánh sáng và chữ đều đọc số đó.
2. **Quán tính.** Giá trị hiển thị đuổi theo giá trị cuộn. GSAP có sẵn cách này qua [`scrub` trong ScrollTrigger](https://gsap.com/docs/v3/Plugins/ScrollTrigger/).
3. **Ba lớp chiều sâu.** Tiền cảnh mờ hoặc tối, vật chính, nền có sương. Cả BRUMA, Kage và Hanami đều làm vậy.
4. **Mỗi chương một ý.** Một góc máy, một chi tiết, tiêu đề hai đến bốn từ.
5. **Chữ nằm trong không gian.** Tên lớn bị vật chính che một phần, hoặc trồi lên từ sàn.
6. **Đổi cảnh có lý do.** Tắt đèn, khói loang, đi qua cửa. Rất ít cắt hình đột ngột.
7. **Trả quyền điều khiển.** Sau đoạn dẫn, người dùng tự nhìn quanh và chọn.
8. **Nội dung vẫn phẳng.** Bảng giá, thông số và hỏi đáp là HTML bình thường.

## 6. Đối chiếu với app

| Yếu tố | App hiện có | Còn thiếu |
| --- | --- | --- |
| Không gian liên tục | 10 cổng, một canvas giữ suốt phiên | |
| Đường camera | Đi bộ có tăng tốc và phanh mềm khi đổi trang | Không phản ứng với cuộn hoặc chuột |
| Cuộn mượt | Lenis ở trang chủ, mức chất lượng cao | Chưa nối với camera |
| Ánh sáng theo chương | Ban đêm ở `/luyen-de` | |
| Tiền cảnh | Cánh hoa rơi | Chưa có lớp cành lá sát ống kính |
| Chữ trong cảnh | Biển chữ trên cổng | Biển nhỏ, chưa có khoảnh khắc tới nơi |
| Chữ học phẳng | Đã là quy tắc | |

Khác biệt quan trọng: BRUMA và ÁPICE là trang xem một lần. App học được mở mỗi ngày, nên một đoạn dẫn 20 giây sẽ thành vật cản từ lần thứ hai.

## 7. Đề xuất

Xếp theo hiệu quả so với chi phí. Đây đều là [SUY LUẬN]; mục 1 và 2 đã dựng thử, kết quả ở cuối danh sách.

**1. Thêm cành anh đào ở tiền cảnh trang chủ.** Một hoặc hai ảnh WebP trong suốt sát mép màn hình, hơi mờ, render từ chính cây anh đào của app để khớp phong cách. Không thêm lượt vẽ WebGL. Gói 3D cho điện thoại hiện là 4.532.512 byte trên trần 5.033.164, nên nếu tính ảnh vào gói này thì còn 500.652 byte. Ảnh không được che chữ và nút.

**2. Cho camera trang chủ đi theo cuộn.** Hai điểm dừng trước cổng 1: đứng xa ở đầu trang, tiến gần khi tới phần lộ trình học. Trên máy có chuột, thêm độ lệch rất nhỏ theo con trỏ. Camera tới đích thì ngừng yêu cầu vẽ. Cần kiểm tra chuyến đi bộ sang trang khác vẫn bắt đầu đúng từ vị trí đang đứng. Tắt hẳn khi người dùng chọn giảm chuyển động.

**3. Dàn cảnh khi tới cổng.** Học đoạn tên xe trồi lên từ sàn: khi tới cổng Kanji, chữ 漢 lớn hiện sau cổng rồi mờ đi trong khoảng một giây. Chữ chỉ để trang trí, nội dung học vẫn là HTML. Tốn khoảng một lượt vẽ, mà điện thoại đang ở 13 trên trần 16. Chỉ chạy lần đầu vào mỗi cổng trong phiên.

**4. Đổi ngày sang đêm bằng mảng loang.** Đẹp nhất khi vào `/luyen-de`, nhưng rủi ro cao nhất vì phải sửa nhiều shader. Để sau cùng.

Nên làm thử 1 và 2 cùng lúc ở trang chủ rồi mới quyết định tiếp.

**Đã làm thử 1 và 2 (tối 26/12/2026).** Camera tiến 4 m tới cổng 1 trong một màn hình cuộn và nghiêng tối đa 0,3 m theo chuột. Cành anh đào chỉ hiện trên màn hình rộng, ảnh nặng 77 KB. Khi bấm sang trang khác, chuyến đi bắt đầu từ chỗ camera đang đứng. Chế độ giảm chuyển động và máy không có GPU không chạy phần camera.

| Khung hình khi cuộn trang chủ (RTX 3050, màn 144 Hz) | Trước | Sau |
| --- | --- | --- |
| Máy bàn 1440×900, trung vị / p95 | 6,9 / 7,0 ms | 13,8 / 14,0 ms |
| Điện thoại giả lập, trung vị / p95 | 6,9 / 7,1 ms | 6,9 / 7,1 ms |

Máy bàn chậm hơn vì cảnh phải vẽ lại liên tục trong lúc cuộn, vẫn khoảng 72 khung/giây. Chưa đo trên Android thật và máy chỉ có GPU tích hợp.

**Người dùng đã duyệt, và mở rộng bản nhẹ ngày 27/12/2026.** Camera tiến 2 m ở các trang danh sách: tra cứu Kanji, Ngữ pháp, So sánh ngữ pháp, Đọc hiểu, Tiến độ, Cài đặt. Các trang này không nghiêng theo chuột và không có cành hoa. Cuộn quá màn hình đầu thì cảnh ngủ lại. Flashcard, trắc nghiệm, bài đọc, Tự đọc, chi tiết ngữ pháp và Luyện đề giữ yên. Sổ tay cũng giữ yên, vì chế độ ôn thẻ dùng chung địa chỉ với danh sách sổ.

**Không nên đưa vào app:**

- Chiếm quyền cuộn ở trang học, hoặc đoạn dẫn không bỏ qua được.
- Màn hình chờ đếm tới 100. App nên hiện nội dung học trước, cảnh 3D tới sau.
- Sàn phản chiếu và bloom nhiều tầng trên điện thoại.
- Thẻ học nghiêng hoặc lật trang 3D, vì trái quy tắc giữ chữ phẳng và sắc nét.
- Cài `@designcodeio/threeui` để lấy một hiệu ứng.

## 8. Giới hạn

- Hai video quay màn hình laptop bằng điện thoại ở 576×1024, nên chi tiết nhỏ và tốc độ khung không đọc được chính xác.
- Chưa nghe âm thanh của video.
- Chưa đo FPS của Kage hay các trang ThreeUI khác, và chưa thử trên điện thoại.
- Số lượt vẽ và dung lượng của app lấy từ kế hoạch ngày 26/12 và `asset-manifest.json`, không đo lại.
