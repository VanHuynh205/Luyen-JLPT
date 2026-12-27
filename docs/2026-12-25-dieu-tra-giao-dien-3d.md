# Báo cáo chung: nâng giao diện 3D của app luyện JLPT

Ngày 25/12/2026. Opus 5.6 và GPT-6.3 Astra điều tra độc lập, phản biện chéo, rồi đồng thuận ở vòng duyệt thứ hai. Opus soạn bản này. Mục 0 là phần kiểm tra lại của điều phối viên. Lỗi trong mã nguồn được ghi chi tiết ở [báo cáo review](code-review/2026-12-25-review-canh-3d.md).

## 0. Kiểm tra lại và ý kiến của điều phối viên

Đã đối chiếu lại với nguồn: ảnh chụp prompt ở reply của hai clip, mã `WebGLRenderer` của Highwater, dung lượng asset 4.831.568 byte cho mobile, việc 10 GLB không có UV thứ hai, CSP chặn worker của KTX2, và ghi chú của Chrome về WebGPU trong WebView. Các điểm này đúng.

Hai chỗ còn bất đồng ở mục 7, đề xuất của tôi:

- **Trần 16 lượt vẽ:** nên hạ xuống thành chỉ số phụ và lấy thời gian khung làm tiêu chí chính. App đang đạt 15 lượt vẽ mà vẫn giật, và chính việc gộp để giữ trần tạo ra phần CPU nặng nhất. Đổi quy tắc trong `AGENTS.md` sau khi có số đo của việc 3.
- **Chọn phong cách:** nên làm ba ảnh mẫu sớm. Việc này không đụng vào mã và quyết định cách làm asset về sau.

**Nhãn:** [BẰNG CHỨNG] đọc, nhìn hoặc đo được. [TÁC GIẢ NÓI] lời kể hoặc yêu cầu của tác giả, chưa kiểm chứng. [SUY LUẬN] đánh giá hoặc đề xuất. Số đo hiệu năng do điều phối viên lấy trên laptop AMD tích hợp. "Di động" là giả lập 412×915 với CPU chậm 4 lần, **không phải Android thật**.

## 1. Kết luận

1. **Giữ Three.js/R3F và WebGL2, sửa trên giao diện hiện có.** Chưa có bằng chứng nào cho thấy đổi engine, WebGPU hay Gaussian splatting giải quyết tốt hơn các lỗi đang có.
2. **Làm mượt trước, làm đẹp sau.** Khi đi giữa các cổng, bản di động giả lập có p95 154,6 ms và 14% khung vượt 33 ms. Tăng chi tiết lúc này sẽ che lỗi và có thể làm nặng thêm.
3. **Bốn lỗi cần sửa trước:** cập nhật cây tốn CPU khi đi; bóng nhảy tới cổng đích; cảnh vẽ liên tục lúc người học đang đọc; bậc giảm tải đầu tiên trên điện thoại không giảm gì.
4. **Hai video mẫu rất có khả năng là phim render sẵn bằng Cycles.** Nên học quy trình và cách bố trí ánh sáng, không lấy chúng làm chuẩn tốc độ cho web.
5. **Sau khi mượt mới thử vật liệu và bake ánh sáng** trên đoạn cổng 1–2, kèm ảnh tĩnh render từ chính cảnh đó cho lúc chờ và lúc tắt 3D.

## 2. Câu A: ba tác giả làm thế nào

### 2.1. Bảng so sánh

| | semichenkko, ngõ đêm | ditherxyz, đường samurai | 0xMovez |
| --- | --- | --- | --- |
| Loại nội dung | Một clip 20 giây | Một clip 10,55 giây | Bài tổng hợp nhiều dự án |
| Model | [TÁC GIẢ NÓI] Astra 6.3 | [TÁC GIẢ NÓI] Opus 5.6 | [TÁC GIẢ NÓI] GPT-6.3 Astra, Gemini 4 Neon làm người chấm |
| Công cụ | Prompt: Blender Python, Cycles | Prompt: Blender qua MCP, Cycles | Codex, Playwright, FFmpeg; Three.js, Blender, Unreal hoặc C++ tùy ví dụ |
| Asset | Prompt: PBR Poly Haven. Nguồn mèo, xe, lon không rõ | Prompt: Poly Haven 4K–8K. Nguồn nhân vật không rõ | Tùy ví dụ: code, fal, Tripo, Higgsfield, Poly Haven, MakeHuman |
| Ánh sáng | Huỳnh quang lạnh, đèn lồng ấm, bóng mềm | Sương thể tích, đèn giấy ấm, ánh sáng gián tiếp | Highwater: đèn thời gian thực và shadow map |
| Vật liệu | Nhựa đường ướt, vũng nước, vết nứt | Đá ướt, displacement, AO, mòn cạnh, bẩn, rêu | Tùy ví dụ |
| Camera | Góc nhìn thứ nhất theo kịch bản | Qua vai, 35 mm, quán tính nhẹ | Khóa đường camera và thời gian để so ảnh |
| Hậu kỳ | Chỉnh màu điện ảnh | Prompt: OIDN, AgX, chỉnh màu, nhòe chuyển động nhẹ | Highwater: ACES |
| Tự phê bình | Không thấy trong prompt của clip | Prompt: render thử, chỉ lỗi, sửa theo vòng | Chụp cùng góc, tìm năm lỗi nặng, sửa, chụp lại |
| Cách tạo hình | Rất có khả năng là offline | Rất có khả năng là offline | Lẫn cả offline và realtime |

Prompt của hai clip nằm ở **reply đầu tiên** của mỗi tác giả. Opus đọc qua Chrome bằng bản X tự dịch sang tiếng Việt.

### 2.2. Pipeline từng bước

**semichenkko.** Các bước dưới đây lấy từ article tháng 11, viết cho Claude. Article không ghi lại phiên làm ngõ đêm.

1. Thăm dò cảnh qua Blender MCP, rồi lưu từng bước thành script Python chạy lại được.
2. Lấy ảnh tham chiếu trực giao và một kích thước thật; ghi các phần vào `parts.json`.
3. Vật đo được thì dựng bằng code. Vật hữu cơ thì dùng công cụ sinh mesh rồi làm sạch trong Blender.
4. Mỗi lần làm một phần, render cạnh ảnh mẫu, sửa tối đa ba vòng.
5. Nhờ một phiên mới chấm, trả về tối đa năm lỗi có số đo. Ý này lấy từ dự án dựng nhà của người khác.

**ditherxyz.** Article mô tả máy cassette và một phố Tokyo, không phải cảnh samurai.

1. Chốt kích thước và quan hệ tiếp xúc trong `parts.json`.
2. Khối xám, bo cạnh, rồi vật liệu và ánh sáng; mỗi giai đoạn dừng lại để duyệt.
3. Dùng script tìm khe hở, mở ảnh render, sửa lỗi nặng nhất.
4. Với cảnh lớn: tách mã theo việc, xem chuyển động ở khung nhỏ, lưu từng khung, chỉ render lại vùng lỗi.

Riêng prompt samurai yêu cầu biến một cảnh có sẵn thành bản chân thực. Đây là bước nâng cấp, không phải dựng từ con số không.

**0xMovez.**

1. Viết brief tả nơi chốn, ánh sáng, camera và điều kiện đạt.
2. Chọn công cụ theo đầu ra: Three.js cho cảnh đi lại, Blender cho phim, Unreal cho thế giới lớn.
3. Dùng một đồng hồ và hạt ngẫu nhiên cố định, để cùng thời điểm luôn ra cùng khung hình.
4. Duyệt wireframe và khối xám trước vật liệu.
5. Chụp, chấm, sửa và chụp lại đúng góc.

### 2.3. Bằng chứng về cách render

- [BẰNG CHỨNG] Prompt của cả hai clip yêu cầu Cycles; bản samurai ghi 256 mẫu, OIDN và 1440p.
- [BẰNG CHỨNG] Khung 06 và 08 của ngõ đêm có hạt nhiễu trên nhãn lon. Khung 02 và 03 của samurai có dải quét giữa wireframe, khối xám và bản cuối, trong khi HUD đứng yên.
- [SUY LUẬN] Các dấu hiệu này hợp với render offline. Prompt là yêu cầu, không phải nhật ký render, nên chưa thể coi là chứng minh tuyệt đối.
- [BẰNG CHỨNG] Cả hai MP4 lưu ở 60 khung/giây. Đó là tốc độ phát, không phải tốc độ dựng hình.
- [BẰNG CHỨNG] Highwater của 0xMovez là trường hợp realtime rõ nhất: mã công khai tạo [`WebGLRenderer`](https://raw.githubusercontent.com/0xCodez/highwater/9321b0e/src/runtime/stage.js), có [năm mức chất lượng theo số pixel](https://raw.githubusercontent.com/0xCodez/highwater/9321b0e/src/quality.js) và [giảm nhịp phản xạ khi đứng yên](https://raw.githubusercontent.com/0xCodez/highwater/9321b0e/src/reflection.js). Chưa có số đo Android.

### 2.4. Quảng cáo và thực tế

- Hai clip nói workflow ở bên dưới, nhưng article được trích dẫn không kể cách dựng đúng cảnh trong clip.
- Cả hai được gọi là game. Chúng tôi chỉ thấy video, chưa thấy bản điều khiển được.
- Phố Tokyo trong article ditherxyz mất khoảng 24 giây mỗi khung ở 720p trên 4 nhân CPU [TÁC GIẢ NÓI]. 541 khung nhân 24 giây là khoảng 3,6 giờ, còn tác giả ghi khoảng 4,5 giờ. Không áp số này cho cảnh samurai.
- Bài 0xMovez quảng bá WebGPU, nhưng mã Highwater và mẫu Studio đã kiểm đều dùng WebGL.
- Prompt nhà ga trong bài 0xMovez yêu cầu bake ánh sáng bằng path tracer. Chưa có mã hoặc đầu ra chứng minh bản demo đã làm vậy.

## 3. Hiện trạng app

| Vấn đề | Bằng chứng | Tác động |
| --- | --- | --- |
| **Giật khi đi** | Di động giả lập: p50 17,8 ms, p95 154,6 ms, 27/193 khung trên 33 ms. Trong 7,5 giây, cập nhật cây chiếm khoảng 3,2 giây CPU; các hàm con lồng nhau nên không cộng lại. | Lỗi người dùng dễ cảm thấy nhất |
| **Dựng lại tán gần** | Khi cây gần nhất đổi, `write()` tính lại toàn bộ đỉnh của tán đó (`ToriiCorridorScene.tsx:2070-2081`). Hàm này chiếm khoảng 1,8 giây trong 7,5 giây lấy mẫu và nằm trong khoảng 2,5 giây của `select()`. | Phần CPU lớn nhất đã đo riêng; có thể gây khựng từng đợt |
| **Chọn lại chỉ số cây** | Camera dịch quá 0,1 mm là gọi `select()`, rồi đánh dấu gửi lại đoạn chỉ số từ 0 tới `count` (`ToriiCorridorScene.tsx:2082-2126,2743-2751`). Trừ `write()`, phần này còn khoảng 0,7 giây [SUY LUẬN từ hai số lồng nhau]. | Chi phí thường xuyên khi đi |
| **Dữ liệu gửi lên GPU** | Trung bình khoảng 0,9 MB/khung trên giả lập và 1,9 MB/khung trên desktop. Đây là **tổng** chỉ số và đỉnh của cả cảnh, chưa tách từng bộ đệm. Ngoài cây, thảm cỏ (`springGardenBatch.ts:468-471`) và cánh hoa (`SakuraPetals.tsx:1039-1041`) cũng gửi dữ liệu. | Chưa biết phần nào chiếm nhiều nhất |
| **Bóng nhảy theo đích** | Tâm bóng tính theo cổng đích (`ToriiAtmosphere.tsx:367-387`) và vẽ lại ngay khi đổi đích (`ToriiCorridorScene.tsx:3369-3379`). | Bóng quanh người xem biến mất khi đi xa |
| **Vẽ liên tục khi đứng yên** | Khoảng 144 khung/giây trên màn 144 Hz. Gió và cánh hoa giữ vòng vẽ; hàm dừng hoa cho trang học không có nơi nào gọi. | Nhiều khả năng tốn pin, chưa đo |
| **Phép đo idle sai** | `renderedFramesWhenIdle` vẫn bằng 0 khi cảnh vẽ vì gió. | Test xanh nhưng không chứng minh GPU nghỉ |
| **Giảm tải kém** | Bậc 0 sang 1 chỉ đổi `farTrees`, cờ mà cảnh không đọc. Auto hạ bậc khi ít nhất 8/10 mẫu có trọng số dưới 26 FPS. Một cửa sổ dưới 10 FPS và dài từ 500 ms được tính thành hai mẫu, nên năm cửa sổ như vậy là đủ (`toriiTelemetry.ts:317-368`). | Máy khựng rất nặng được hạ nhanh hơn; máy chạy đều 30–45 FPS không được trợ giúp |
| **Desktop nghẽn ở tô pixel** | Mức high: 23–27 lượt vẽ, khoảng 449.000 tam giác. Giảm còn 1/4 số pixel thì p50 từ 16,2 xuống 6,9 ms. | Cần xem DPR, shader và vùng vẽ chồng |
| **Tải lần đầu chậm** | 6,0 MB, cảnh sẵn sàng sau khoảng 6,7 giây; HDR bắt đầu muộn. Hai mốc cần đo lại trên cùng gốc thời gian. | Chờ lâu, ánh sáng có thể đến sau |
| **Vật liệu gần đơn giản** | Atlas cổng 512×512; vài mảng gần như một màu, normal ít biến thiên. Không có `lightMap` hay `aoMap`. | Có thể kém thật; chưa kiểm bằng ảnh chấm mù |

**Giới hạn cần giữ:** test chặn dữ liệu 3D mobile ở 5.033.164 byte. Hiện dùng 4.831.568, **còn 201.596 byte**. Trần 5 MiB trong script rộng hơn, nhưng vượt mức của test là CI đỏ.

### Quy tắc 16 lượt vẽ còn hợp lý không?

[BẰNG CHỨNG] App đạt 15 lượt vẽ mà p95 vẫn 154,6 ms. Vậy ít lượt vẽ không bảo đảm mượt. Việc gộp cây để giữ trần này kéo theo chi phí CPU nói trên.

**Kết luận chung:** giữ trần cho bản phát hành, nhưng cho phép nhánh thử nghiệm vượt trần để đo. Chỉ đổi quy tắc khi số đo trên máy thật cho thấy bản vượt trần tốt hơn rõ.

## 4. Câu B: đưa được gì lên WebGL2 trên Android tầm trung

"Không" ở đây nghĩa là không phù hợp ngân sách của app này, không phải WebGL2 bất khả thi.

| Hiệu ứng | Dùng trực tiếp? | Cách thay |
| --- | --- | --- |
| Path tracing, ánh sáng dội nhiều lần | Không | Bake AO và ánh sáng gián tiếp bằng Cycles |
| Bóng mềm tĩnh | Có, khi bake | Giữ shadow map cho vật gần đến khi bản bake đạt |
| Sương thể tích, ray marching | Không | Giữ `FogExp2`, giảm tương phản nền xa |
| Tia nắng | Bản giả | Một vài tấm hẹp mờ dần theo góc nhìn; bỏ nếu lộ mép |
| SSS ở cánh hoa, giấy đèn | Bản giả | Sắc ấm khi ngược sáng, texture phát sáng |
| Displacement dày | Không | Bo cạnh thật ở viền; normal và AO bake cho chi tiết nhỏ |
| Đá ướt | Một phần | Vùng roughness thấp, normal nhẹ, phản xạ PMREM |
| Phản xạ toàn cảnh | Không nên | Vệt sáng cục bộ quanh đèn |
| Cây hàng triệu tam giác | Không | LOD gần, impostor xa |
| Chỉnh màu, LUT | Có | Gộp vào shader hoặc lượt màu đang có |
| Bloom, SSAO, DOF, motion blur | Không mặc định trên mobile | Quầng đèn giả; hiệu ứng nặng chỉ dùng cho ảnh render |

**Lưu ý khi bake:**

- Cả 10 GLB chưa có UV thứ hai, và hàm gộp mesh hiện bỏ UV này (`ToriiCorridorScene.tsx:882-952`). Thêm lightmap vào GLB mà không sửa hàm gộp sẽ không có tác dụng đúng.
- Mười cổng dùng chung UV nên không thể tự nhận mười kiểu bóng khác nhau.
- Thử theo thứ tự: AO trên màu đỉnh cho cổng, sau đó mặt nạ ánh sáng theo tọa độ thế giới cho mặt đường.
- Mặt nạ có thể gói AO, phần được nắng và ánh đèn vào ba kênh, để vẫn chuyển ngày/đêm. Đây là thử nghiệm, chưa đủ căn cứ để tắt toàn bộ bóng và đèn.

## 5. Câu C: xếp hạng phương án

Các cột đánh giá là [SUY LUẬN], chưa đo trên Android thật.

| Hạng | Phương án | Hình | FPS và pin Android | Dung lượng | Rủi ro | Công sức |
| --- | --- | --- | --- | --- | --- | --- |
| **1** | **Giữ R3F/WebGL2, sửa hiệu năng, rồi làm lại asset và bake** | Tốt ở các góc đã biết, giữ chiều sâu | Khả năng cải thiện cao nhất vì sửa đúng lỗi đã đo | Phải thay file cũ; còn 0,2 MB | UV, bóng kép, chuyển ngày/đêm | **Vừa** |
| **2** | **Ảnh tĩnh render sẵn, bổ trợ cho hạng 1** | Rất tốt khi đứng yên | Nhẹ nhất | Hai WebP hiện có 305.530 byte | Lệch hình khi chuyển sang 3D | **Nhỏ** |
| 3 | Anime/toon trên cùng renderer | Có cá tính, dễ đồng nhất | Có thể nhẹ hơn; viền toàn màn hình có thể nặng | Có thể giảm | Khác ảnh chuẩn Kyoto đã chốt | **Vừa** |
| 4 | WebGPU/TSL | Không tự đẹp hơn | Chưa rõ lợi ích | Asset gần như cũ | Viết lại shader, hai backend | **Lớn** |
| 5 | Gaussian splatting | Hấp dẫn với cảnh đã quét | Rủi ro ở sắp xếp và tô pixel | Chưa có mẫu vừa ngân sách | Ngày/đêm, đi xuyên cổng | **Lớn** |
| 6 | Unity, Godot, Unreal, PlayCanvas, Babylon | Tùy asset | Không có số đo cho thấy lợi | Thường thêm runtime | Làm lại route, offline, camera | **Lớn** |

**Các biến thể của phương án 2.** Video, panorama 360 và parallax cho cả tuyến không phù hợp làm nền chính. Người dùng có thể quay lại hoặc đổi đích giữa đường, và panorama chỉ đúng quanh một điểm nhìn.

**Anime là lựa chọn mỹ thuật, không phải kỹ thuật cạnh tranh.** Nếu người dùng chọn anime, nó thành phong cách của hạng 1. Hai WebP dự phòng hiện có đã mang nét minh họa game, nên cần đưa vào ảnh so sánh.

### Dữ kiện chính về các phương án khác

**WebGPU**
- Đồ họa web, gồm WebGPU, bật theo mặc định trong Android WebView; ứng dụng có thể tắt: [Chrome, 15/12/2026](https://developer.chrome.com/blog/new-in-webgpu-157-160). Trang không nêu phiên bản đầu tiên, GPU hay Android tối thiểu riêng cho WebView.
- Bảng [trạng thái WebGPU](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status) nói về Chrome Android, không nên áp thẳng cho WebView.
- [Tài liệu WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/browser-features) không liệt kê WebGPU. Điều đó không chứng minh có hay thiếu hỗ trợ.
- [Three.js](https://threejs.org/manual/pages/webgpurenderer.html) vẫn coi `WebGPURenderer` là thử nghiệm và không hỗ trợ `ShaderMaterial`, `onBeforeCompile`, `EffectComposer` cũ. Cảnh hiện dùng nhiều phần này.

**Gaussian splatting**
- Spark ước lượng [1–2 triệu splat cho điện thoại Android](https://sparkjs.dev/docs/performance/); renderer LoD mới mặc định [500.000 trên mobile và cần Three r179 trở lên](https://sparkjs.dev/docs/new-spark-renderer/). Dự án dùng r176.
- PlayCanvas nêu [tô pixel là điểm nghẽn chính](https://developer.playcanvas.com/user-manual/gaussian-splatting/building/performance/). Desktop của app cũng đang nghẽn ở đó.

**Engine khác**
- Unity có nêu [Chrome 58+ trên Android và cách nhúng qua WebView](https://docs.unity.com/en-us/engine/current/manual/platform-specific/webgl/intro/browsercompatibility). Điều này chưa chứng minh nó chạy tốt trong app Tauri này.
- Tauri dùng [WebView2 trên Windows và WebView của hệ thống trên Android](https://v2.tauri.app/reference/webview-versions/), nên vẫn phải thử theo từng bản đóng gói.

## 6. Câu D: nên làm gì

**Sửa trên giao diện hiện có là tốt nhất.** Kỹ thuật cần bổ sung là cập nhật cây ít hơn, bóng theo camera và bake chọn lọc.

Các ngưỡng cải thiện dưới đây là đề xuất, chưa phải kết quả đo.

### Việc 1. Ghi mốc trên máy thật và sửa phép đo

- Dùng một Android tầm trung với bản release, chạy cả Chrome và Tauri; thêm web desktop và Tauri Windows.
- Chạy năm lần các tuyến 1→2, 1→10, 7→2, và 2→8 rồi đổi sang 4.
- **Đạt khi:** có p50/p95/p99, tỷ lệ khung trên 33 và 50 ms, thời gian CPU của cây, byte gửi lên GPU, đỉnh lượt vẽ, máy, GPU, WebView và nhiệt độ. Số khung khi đứng yên được đếm tại canvas. Có ảnh 360×800 và 1280×800, ngày và đêm.

### Việc 2. Cho cảnh nghỉ khi người học đang đọc

- Dừng cả gió lẫn cánh hoa. Trang chủ có thể giữ chuyển động.
- **Đạt khi:** sau tối đa 2 giây lắng, có **0 khung 3D mới trong 10 giây** ở trang học, khi khóa thi và khi ẩn tab. Phản hồi lúc cần 3D có p95 không quá 100 ms. Ba lượt đo điện 10 phút có ghi sai số.

### Việc 3. Giảm giật khi đi

So bản gốc với các cách sau, cùng camera, chất lượng và DPR:

- **A. Bỏ `write()` khi đang đi.** Tách tán gần sang instancing, thêm khoảng 1–2 lượt vẽ. Thử trước vì nhắm vào phần CPU lớn nhất đã đo riêng.
- **B. Giảm số lần `select()`.** Giữ 16 lượt vẽ nhưng chỉ chọn lại cây khi camera qua một khoảng đủ lớn hoặc LOD đổi, có vùng đệm để không mất mặt gỗ. Cách này không tự loại bỏ `write()`.
- **C. Thử multi-draw** qua [`BatchedMesh`](https://threejs.org/docs/pages/BatchedMesh.html). Ý này của Opus, Astra chưa nêu ý kiến riêng. Nó có thể tránh chép lại chỉ số, nhưng không tự giải quyết `write()` nếu tán gần vẫn được dựng lại trên CPU. Mã Three r176 tính nó là một lượt khi có `WEBGL_multi_draw`, còn thiếu extension thì vẽ từng phần. [MDN](https://developer.mozilla.org/en-US/docs/Web/API/WEBGL_multi_draw) ghi mức hỗ trợ còn hạn chế, nên phải kiểm trên WebView thật.

Trước khi so, ghi riêng thời gian `write()`, thời gian `select()` không tính `write()`, và số byte của từng bộ đệm: cây, cỏ, cánh hoa. Đánh dấu khung đổi cây gần nhất để kiểm tra nó có trùng với các khung khựng hay không.

**Đạt khi:** tỷ lệ khung trên 33 ms giảm ít nhất một nửa trong 4/5 cặp chạy; không mất cây hoặc nhấp nháy. Chỉ đề nghị nâng trần 16 nếu cách vượt trần có p95 tốt hơn cách tốt nhất trong trần ít nhất 20% và không tăng điện năng ngoài sai số.

### Việc 4. Cho bóng đi theo camera

- Dời tâm bóng theo từng đoạn có vùng chồng lấn, không cập nhật mỗi khung. Kiểm cả hai đèn điểm ban đêm vì chúng cũng nhảy theo đích.
- **Đạt khi:** ở cùng vị trí mắt, ảnh trước và sau khi đổi đích không mất bóng gần. Kiểm mỗi 0,5 m trên tuyến dài, cả hai chiều. Khung cập nhật bóng không làm xấu mức p95 đạt được ở việc 3.

### Việc 5. Làm giảm tải có tác dụng và tải nhanh hơn

- Nối `farTrees` vào cảnh hoặc bỏ bậc đó. Thử DPR 1,5 xuống 1,25 và shader mặt đất đơn giản hơn. Cân nhắc trần theo tổng số pixel cho desktop.
- Xem lại ngưỡng 26 FPS và tính cả tỷ lệ khung khựng.
- Bắt đầu tải đúng bộ đá và HDR cần dùng cùng lúc với GLB.
- **Đạt khi, với bậc còn WebGL (0–3):** mỗi lần hạ bậc giảm p95 ít nhất 10% trong cảnh nghẽn tương ứng. Máy chạy đều 40 FPS được giảm tải.
- **Đạt khi, với bậc ảnh tĩnh (4–5):** không còn canvas, 0 khung 3D mới trong 10 giây; ảnh hiện trong 500 ms từ lúc hạ bậc và không có khung trống. Không đo p95 của khung 3D ở đây vì app đã tắt WebGL. Mốc 500 ms là đề xuất.
- **Đạt khi, với tải lần đầu:** qua năm lượt tải lạnh, thời gian tới khung đủ ánh sáng giảm ít nhất 20%, không tải thừa đá 2K hay HDR còn lại, và thẻ học không hiện chậm hơn.

### Việc 6. Chốt phong cách bằng ảnh

- Render cùng một góc ở cổng 1 theo ba kiểu: chân thực, cách điệu như WebP hiện có, anime. Có thể làm song song với việc 1–5 vì không sửa app.
- **Đạt khi:** người dùng chọn một kiểu và ảnh được lưu làm chuẩn so sánh.

### Việc 7. Làm mẫu đoạn cổng 1–2

- Cải thiện normal và roughness ở atlas 512 trước, rồi mới so với 1K. Thử AO màu đỉnh, sau đó mặt nạ ánh sáng ở mặt đường. Kiểm thêm ánh sáng cổng 7 và sân cuối.
- Mở rộng công cụ `torii:inspect`: chế độ khối xám và ô caro hiện không áp lên cổng, đèn đá và đường.
- **Đạt khi:**
  - ít nhất 10/12 cặp ảnh chấm mù chọn bản mới, và chữ không khó đọc hơn ở cặp nào;
  - không có bóng kép, đường nối UV hay vệt nắng ban đêm;
  - trên màn 60 Hz, nhắm 60 FPS khi đi, p95 không quá 20 ms, dưới 1% khung trên 50 ms;
  - sau 10 phút, p95 không tăng quá 10%;
  - dữ liệu 3D mobile không quá 5.033.164 byte.

### Việc 8. Đổi ảnh tĩnh, nhân rộng và đóng gói

- Render lại hai ảnh dự phòng từ cảnh mới và giữ tên file cũ. Chỉ thêm ảnh đêm riêng nếu lớp phủ hiện tại sai ánh đèn.
- Áp dụng mẫu cho 10 cổng.
- **Đạt khi:** tổng 3D không quá 12 MiB, `dist` không quá 22.000.000 byte, APK ARM dưới 60 MiB; không có lỗi CSP hay yêu cầu CDN; chạy được ngoại tuyến; test, typecheck, lint và E2E đều xanh.

### Chưa làm lúc này

- Tăng texture, cỏ, cây hoặc bật hậu kỳ trên mobile trước việc 5.
- Chuyển KTX2: loader đang cài tạo worker từ `blob:`, còn CSP mobile chỉ cho `worker-src 'self'`. Không nên nới CSP chỉ vì texture.
- Chuyển WebGPU, splat hay engine khác khi chưa có bản thử thắng số đo của việc 5.

## 7. Bất đồng còn lại

| Chủ đề | Opus | Astra | Cách giải quyết |
| --- | --- | --- | --- |
| Vai trò của trần 16 lượt vẽ | Nên coi là chỉ số phụ; thời gian khung mới là tiêu chí chính | Giữ làm quy tắc cho đến khi máy thật chứng minh cần đổi | Kết quả việc 3 và quyết định của người dùng |
| Multi-draw / `BatchedMesh` | Đáng thử sau cách A, vì có thể giảm chép chỉ số | Không nêu ý kiến riêng khi duyệt | Thử ở việc 3, bỏ nếu WebView thiếu extension hoặc không nhanh hơn |
| Thời điểm chọn phong cách | Chọn sớm, song song với phần hiệu năng | Xếp vật liệu và mỹ thuật sau hiệu năng | Chỉ làm ảnh sớm; sửa asset trong app vẫn sau việc 5 |
| Ngưỡng chấm ảnh | 10/12, vì 9/12 vẫn có khoảng 7% khả năng do ngẫu nhiên | 9/12 | Báo cáo dùng 10/12 |

Không còn bất đồng về hướng chính, thứ tự hiệu năng trước hình ảnh, yêu cầu 0 khung khi đọc, ngân sách 5.033.164 byte, hay việc giữ trần 16 cho bản phát hành. Về hai video, Astra đã kiểm bốn ảnh reply, xác nhận hai prompt yêu cầu Cycles và chấp nhận cách viết "rất có khả năng".

## 8. Những gì đã sửa so với vòng 1

**Opus rút hoặc sửa:** mức 12.000 tam giác mỗi cổng; việc cho phép 15 FPS ở trang học; đề xuất bốn ảnh 0,8 MB; suy luận demo nhà ga đã bake; việc xếp vật liệu trước lỗi giật; giả định ánh sáng lặp đúng mỗi 10 m. Sau đánh giá của Astra: không quy 0,9 MB/khung cho riêng chỉ số cây; mô tả đủ điều kiện hạ bậc; tách tiêu chí cho bậc WebGL và bậc ảnh tĩnh.

**Astra sửa:** ngân sách mobile còn lại; đưa ảnh tĩnh bổ trợ lên trước anime; ghi nhận Poly Haven và Cycles theo prompt; đưa chi phí cập nhật cây và lỗi vị trí bóng vào đầu kế hoạch.

## 9. Giới hạn

- Chưa có số đo trên Android thật. Không có căn cứ để hứa mức tăng FPS hay thời lượng pin.
- Hai agent chưa tự chạy app. Số đo hiệu năng là của điều phối viên; hai agent chỉ đối chiếu cơ chế với mã.
- Chưa dựng thử bản bake, `BatchedMesh` hay phong cách anime.
- Chưa xem hết ảnh và các bài nhúng trong ba article, cũng chưa xem reply của bài 0xMovez.
- "Vật liệu làm hình kém thật" vẫn là giả thuyết cho đến khi có ảnh app và chấm mù.

## 10. Nguồn

**Bài gốc**
- semichenkko: https://x.com/semichenkko/status/2134071807774802021 và article https://x.com/semichenkko/status/2125607927939551327
- 0xMovez: https://x.com/0xMovez/status/2133949526553567667
- ditherxyz: https://x.com/ditherxyz/status/2136229468687503637 và article https://x.com/ditherxyz/status/2135843391292510690

**Mã công khai của 0xMovez, commit `9321b0e`**
- https://raw.githubusercontent.com/0xCodez/highwater/9321b0e/src/runtime/stage.js
- https://raw.githubusercontent.com/0xCodez/highwater/9321b0e/src/quality.js
- https://raw.githubusercontent.com/0xCodez/highwater/9321b0e/src/reflection.js
- https://raw.githubusercontent.com/0xCodez/highwater/9321b0e/src/sunlight.js
- https://raw.githubusercontent.com/0xCodez/highwater/9321b0e/CREDITS.md
- https://raw.githubusercontent.com/0xCodez/astra-3d-studio/main/templates/scene/stage.js

**Tài liệu kỹ thuật**
- Three.js WebGPURenderer: https://threejs.org/manual/pages/webgpurenderer.html
- Three.js BatchedMesh: https://threejs.org/docs/pages/BatchedMesh.html
- Three.js MeshToonMaterial: https://threejs.org/docs/pages/MeshToonMaterial.html
- Three.js KTX2Loader: https://threejs.org/docs/pages/KTX2Loader.html
- MDN WEBGL_multi_draw: https://developer.mozilla.org/en-US/docs/Web/API/WEBGL_multi_draw
- R3F, vẽ theo yêu cầu: https://r3f.docs.pmnd.rs/advanced/scaling-performance
- Chrome, WebGPU 157–160: https://developer.chrome.com/blog/new-in-webgpu-157-160
- Trạng thái triển khai WebGPU: https://github.com/gpuweb/gpuweb/wiki/Implementation-Status
- WebView2: https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/browser-features
- Tauri WebView: https://v2.tauri.app/reference/webview-versions/
- Spark: https://sparkjs.dev/docs/performance/ và https://sparkjs.dev/docs/new-spark-renderer/
- PlayCanvas splat: https://developer.playcanvas.com/user-manual/gaussian-splatting/building/performance/
- Unity Web: https://docs.unity.com/en-us/engine/current/manual/platform-specific/webgl/intro/browsercompatibility

**Tài liệu nội bộ của cuộc điều tra:** [BRIEF](BRIEF.md), [Opus 1](opus-1.md), [Opus phản biện](opus-2-phan-bien.md), [Astra 1](astra-1.md), [Astra phản biện](astra-2-phan-bien.md).
