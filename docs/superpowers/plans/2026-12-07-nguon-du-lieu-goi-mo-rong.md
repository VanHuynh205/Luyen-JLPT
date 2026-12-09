# Nguồn dữ liệu đã xác minh & Thiết kế đóng gói cho 4 Gói mở rộng *(Bản hiệu đính sau thẩm định Đợt 3 & phản biện GPT 6.2 Astra High)*

- **Ngày tạo gốc:** 2026-12-07 · **Ngày hiệu đính chốt cuối:** 2026-12-08
- **Tài liệu chốt đồng thuận:** [2026-12-08-quyet-dinh-chot-bo-du-lieu-va-tai-nguyen.md](./2026-12-08-quyet-dinh-chot-bo-du-lieu-va-tai-nguyen.md) · **Báo cáo kiểm toán Đợt 3:** [2026-12-08-kiem-chung-uy-tin-nguon-hoc-lieu.md](./2026-12-08-kiem-chung-uy-tin-nguon-hoc-lieu.md)
- **Phạm vi:** 4 nhóm gói mở rộng tải rời của dự án `Luyen_JLPTN4` (`audio-*` + `pitch-*`, `tokenizer-wasm`, `kanjivg-*`, `dict-javi-core`)
- **Ràng buộc bắt buộc:**
  - **2 cấu hình đóng gói tách bạch:** `public-open` (mặc định cho kho Git chia sẻ, web deploy công khai, GitHub Releases — chỉ chứa tài nguyên có quyền phân phối mở đã xác minh) và `personal-study` (chỉ bật cục bộ trên máy cá nhân qua cờ tường minh cho dữ liệu học cá nhân).
  - **Mã nguồn `AGPL-3.0-only`:** Toàn bộ gói mở rộng phân phối dạng gói dữ liệu rời ngoài `frontend/public/packs/` (cơ chế *aggregation* độc lập theo AGPL §5), không biên dịch hay nhúng vào mã nguồn TypeScript.
  - **Quy tắc `AD-18` (0% AI cloud):** Mọi bước tách từ, tra từ điển, nhận diện nét viết và tổng hợp giọng nói (nếu bật ở profile tùy chọn) đều chạy 100% ngoại tuyến; không gọi API AI đám mây.
  - **Trần kỹ thuật:** `MAX_EXTENSION_BYTES = 104_857_600` (100 MiB, `frontend/src/core/extensions/validate.ts`), đường dẫn tar chỉ dùng ASCII (`isSafeEntryPath`), tra từ điển mục tiêu p95 `< 50 ms` (cần đo trên gói thật), tách từ Worker `< 150 ms`.

---

## 1. Bảng tổng hợp nguồn dữ liệu đã chốt cho 4 Gói mở rộng (3 trục độc lập)

| Gói mở rộng | Nguồn chốt sử dụng (duyệt theo tệp) | URL chính thức (đã xác minh) | Phiên bản / Quy mô | Trục 1: Sư phạm · Trục 2: Quyền phân phối · Trục 3: Kiểm chứng | Profile phát hành |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`audio-n4-exams`** | 6 tệp audio đề N4 sẵn có trong `infra/de_jlptn4/` và `infra/de_jlptn4_2/` (`n4-2013-07`, `2017-07`, `2018-12`, `2021-07`, `2021-12`, `2024-07`) | Nội bộ cục bộ (bản quyền băng gốc thuộc JEES / Japan Foundation) | 6 đề (`13.718,82s` ≈ 3h48m39s; `145,40 MB` → ~48,0 MB Opus 28 kbps mono `voip`). 3 đề thiếu audio (`2023-07`, `2025-07`, `2024-12`). | **Sư phạm:** A (băng gốc) · **Quyền:** Chưa có quyền phân phối công khai/offline (`private-signed` chỉ kiểm soát tải, không cấp quyền bản quyền) · **Kiểm chứng:** Đã đo bằng `ffprobe`, chưa đối chiếu hết transcript. | **`personal-study` only** *(chỉ mở khi có văn bản cấp quyền cho đúng bản ghi & quyền lưu offline)* |
| **`audio-vocab` — Tầng 1** | **Giọng bản xứ #1:** Kanji alive *(duyệt riêng bộ ghi âm từ ví dụ, khớp cả mặt chữ + cách đọc)*<br>**Giọng bản xứ #2:** TUFS Open Language Resources MP3 *(đối chiếu ngôn ngữ, cách đọc & dạng từ thực phát)*<br>**Dự phòng thiết bị:** Web Speech cục bộ (`localService === true`, không tính vào số clip đóng gói) | `https://github.com/kanjialive/kanji-data-media`<br>`https://malindo.aa-ken.jp/TUFSOpenLgResources.html` | Kanji alive: ~10.187 clip bản xứ 32 kHz (1.235 Kanji).<br>TUFS: từ vựng cơ bản + câu ví dụ có MP3.<br>Gói Opus 28 kbps: ~5–11 MB. | **Sư phạm:** A (clip khớp chính xác) · **Quyền:** Mở sạch (`CC-BY-4.0`) · **Kiểm chứng:** Đã xác minh nguồn; chưa đo tỷ lệ phủ trên tập N4/N3. | **`public-open`** |
| **`audio-vocab` — Tầng 2 (tùy chọn)** | **VOICEVOX Nemo** *(chạy trên máy build, không nhúng engine/model vào Tauri)* | `https://voicevox.hiroshiba.jp/nemo/`<br>`https://voicevox.hiroshiba.jp/nemo/term/` | Lấp các từ chưa có clip bản xứ ở Tầng 1. | **Sư phạm:** Chưa chốt *(chờ nghe duyệt mù 30–50 mẫu khó: trường âm, xúc âm, thể `ます`, đồng tự dị âm)* · **Quyền:** **Có điều kiện** (miễn phí TM/phi TM khi ghi `VOICEVOX Nemo`, cấm `機械学習での利用` — mọi sử dụng trong học máy, có quyền yêu cầu dừng công bố) · **Kiểm chứng:** Chưa nghe duyệt mẫu. | **Tùy chọn ngoài `public-open`** *(ghi điều khoản đầy đủ & cấp phép theo từng clip trong `CREDITS-AUDIO.json`)* |
| **`pitch-n4` / `pitch-n3`** | **Chính:** Kanjium *(duyệt riêng `accents.txt`)*<br>**Bổ sung #1:** NINJAL UniDic (`aType`)<br>**Bổ sung #2:** Wiktionary Pitch *(qua Kaikki, lọc cứng Tokyo)* | `https://github.com/mifunetoshiro/kanjium`<br>`https://clrd.ninjal.ac.jp/unidic/`<br>`https://kaikki.org/` | Kanjium `accents.txt`: ~124.137 mục (3,23 MB raw). Gói đầu ra ~50–100 KB. | **Sư phạm:** A- (Kanjium/UniDic), B+ (Wiktionary sau lọc Tokyo) · **Quyền:** Mở sạch (`CC-BY-SA-4.0` cho gói `pitch-*`) · **Kiểm chứng:** Đã kiểm mã `pitch.ts`, chưa đối chiếu hết N4/N3. | **`public-open`** |
| **`tokenizer-wasm`** | **Chính:** NINJAL UniDic CWJ **`2.1.2 kana-accent`** *(ghim hash; đọc cột `kana`, lấy `aType` cho `pitch`)*<br>**Bổ trợ từ ghép:** NAIST-jdic `0.6.3b-20111013`<br>**Engine WASM (v0.5+):** Lindera (`MIT`, v7.x) | `https://clrd.ninjal.ac.jp/unidic_archive/cwj/2.1.2/`<br>`https://clrd.ninjal.ac.jp/unidic/`<br>`https://github.com/lindera/lindera` | UniDic 2.1.2: 756.463 dòng (~44 MB zip; đối chiếu thêm 3.1.0/3.1.1).<br>NAIST-jdic: ~280.562 từ.<br>Đầu ra cắt gọn v0.4: 35k–50k mục (~1–1,5 MB gzip). | **Sư phạm:** A có điều kiện (khóa cột `kana`, vá SUW từ ghép) · **Quyền:** Thuần **`BSD-3-Clause`** (không trộn Kanjium/JMdict `CC-BY-SA-4.0` và **tách nhãn Tanos `CC-BY` ra khỏi payload BSD-3**) · **Kiểm chứng:** Đã kiểm mã `tokenizer.worker.ts`; chưa đo benchmark gói thật. | **`public-open`** |
| **`kanjivg-n4` / `kanjivg-n3` / `kanjivg-joyo`** | **Chính (duy nhất trong JSON):** KanjiVG `r20260714` (`main.zip`)<br>**Lọc Jōyō build-time (KHÔNG trộn):** KANJIDIC2 (`<grade>` 1–6, 8) đối chiếu bảng 2.136 Jōyō Bunkacho<br>**Gói bộ thủ rời (tùy chọn):** RADKFILE / KRADFILE **phần 1** (EDRDG) | `https://github.com/KanjiVG/kanjivg/releases/tag/r20260714`<br>`https://www.edrdg.org/kanjidic/kanjidic2.xml.gz`<br>`https://www.edrdg.org/pub/Nihongo/` | KanjiVG `r20260714`: 12,1 MB, ~6.400+ Kanji (phủ 100% 118 N4, 330 N3, 2.136 Jōyō).<br>Gói `.json.gz`: N4 ~80–120 KB, N3 ~220–320 KB, Jōyō ~1,5–2,2 MB. | **Sư phạm:** A (KanjiVG, KANJIDIC2), B+ (RADKFILE phần 1) · **Quyền:** Thuần **`CC-BY-SA-3.0`** cho `kanjivg-*`; **`CC-BY-SA-4.0`** cho KANJIDIC2 & gói rời RADKFILE phần 1 · **Kiểm chứng:** Đã kiểm độ phủ ID & mã `strokeMatcher.ts`; cần thử SVG thật. | **`public-open`** |
| **`dict-javi-core`** | **Kiến trúc 2 lớp:**<br>1. **Nghĩa Việt & Ví dụ mở:** **TUFS Open Language Resources** + **TALPCo** (`CC-BY-4.0`; TALPCo cho ví dụ, nghĩa TUFS xác minh khớp từ) + **Kaikki `vi.wiktionary.org`** *(chỉ mục Nhật→Việt gốc, gắn nhãn `Nguồn Wiktionary`)*<br>2. **Xương sống & Mở rộng:** **JMdict / EDRDG** (`scriptin/jmdict-simplified`, giữ `sensesEn`, gắn nhãn `Tiếng Anh · JMdict`)<br>3. **Siêu dữ liệu:** Kanjium `accents.txt` (`pitch`), ứng viên Hán Việt cấp chữ từ **Unicode Unihan `kVietnamese`** × **KANJIDIC2 `r_type="vietnam"`** *(bắt buộc duyệt tay)* | `https://malindo.aa-ken.jp/TUFSOpenLgResources.html`<br>`https://github.com/matbahasa/TALPCo`<br>`https://kaikki.org/viwiktionary/`<br>`https://github.com/scriptin/jmdict-simplified`<br>`https://www.unicode.org/reports/tr38/#kVietnamese` | `vi.wiktionary`: 8.856 mục sạch (phủ 3,3% N4 / 2,5% N3).<br>JMdict `common`: ~22k+ mục chuẩn.<br>Mục tiêu 30k–42k mục có ít nhất 1 ngôn ngữ (`sensesVi` hoặc `sensesEn`). | **Sư phạm:** A (JMdict), A- (TUFS/TALPCo), B (`vi.wiktionary`, Hán Việt trước duyệt) · **Quyền:** Thuần **`CC-BY-SA-4.0`** (tích hợp `CC-BY-4.0` và `Unicode-3.0` một chiều hợp lệ) · **Kiểm chứng:** Đã kiểm mã `dict-pack.ts`/`search.ts`; chưa đo độ phủ TUFS và p95 gói thật. | **`public-open`** |

> **Choukai N3 hợp pháp (`public-open`):** Đề mẫu chính thức trên `https://www.jlpt.jp/` cấm tái phân phối công khai (chỉ đặt liên kết ngoài). Để có luyện nghe N3 sạch bản quyền, tự biên soạn kịch bản, câu hỏi, đáp án nhiễu và hình minh họa (cho dạng *chọn cách diễn đạt theo tình huống*) đủ 5 Mondai JLPT N3, ghi nhãn rõ *"Bài luyện mô phỏng N3"*, thu giọng có văn bản cấp phép hoặc tổng hợp offline sau khi nghe duyệt.

---

## 2. Danh sách nguồn bị loại / chặn & lý do pháp lý, sư phạm

| Nguồn bị loại / chặn | Nhóm gói | Lý do loại bỏ |
| :--- | :--- | :--- |
| **Kokoro-82M** *(làm TTS mặc định)* | `audio-vocab` | `VOICES.md` tự chấm 5 giọng Nhật chỉ mức `C+` đến `C-` (`jm_kumo` 1–10 phút dữ liệu); lỗi cắt cụt âm và bẹt pitch trên chuỗi ngắn `< 20` token (flashcard từ đơn). |
| **Open JTalk + HTS Voice Mei** | `audio-vocab` | Giọng tổng hợp đời cũ quá máy móc, không đạt chất lượng luyện nghe/phát âm JLPT. |
| **Tatoeba Audio & Tatoeba `vi-ja`** *(mặc định)* | `audio-vocab`, `dict-javi-core` | Lẫn người không phải bản xứ/tạp âm; ~65% câu Nhật từ Tanaka Corpus cũ thiếu tự nhiên, phần lớn cặp `vi-ja` dịch bắc cầu qua tiếng Anh. Đã thay bằng **TUFS / TALPCo (`CC-BY-4.0`)**. |
| **Cầu nối tự động `JMdict × en.wiktionary` (`en → ja ∩ vi`) & dịch phái sinh tự động** vào `sensesVi` | `dict-javi-core` | Rủi ro đa nghĩa tiếng Anh (polysemy drift), mất ranh giới tự/tha động từ (`開く`/`開ける`) và kính ngữ. Bị chặn trộn vào `sensesVi` chính thức. |
| **`trungnt2910/KanjiDictVN`** | `dict-javi-core` | Chưa chứng minh được quyền phân phối phần Hán Việt (README ghi nguồn `hvdic.thivien.net © 2001–2025`), và ghép máy móc âm Hán Việt gây sai từ *kunyomi*/*ateji*. |
| **Lazidi (`lazidi.vn`)** *(pipeline tự động)* | `dict-javi-core` | Chưa xác minh được kho xuất hàng loạt (bulk export) công khai cho phần nghĩa tiếng Việt. |
| **RADKFILE2 / KRADFILE2** (Jim Rose) | `kanjivg-*` | Dùng điều khoản riêng của Jim Rose, không gộp dưới nhãn `CC-BY-SA-4.0` chung của `kradzip.zip` cho tới khi xác minh riêng. |
| **MeCab IPADIC (`2.7.0`) & SudachiDict** | `tokenizer-wasm` | IPADIC dùng giấy phép custom ICOT/NAIST (không phải SPDX `BSD-3-Clause`); SudachiDict là `Apache-2.0` (không qua gate `BSD-3-Clause`). |
| **Kanjium / JMdict / Tanos trộn vào payload `tokenizer-wasm`** | `tokenizer-wasm` | Tránh lây nhiễm `CC-BY-SA-4.0` hoặc trộn `CC-BY` vào gói thuần `BSD-3-Clause`. |
| **AnimCJK & MakeMeAHanzi** | `kanjivg-*` | Giấy phép `Arphic Public License` + `LGPL`; sai chuẩn kỹ thuật (viewBox 1024, thiếu cây `kvg`, MakeMeAHanzi theo tự dạng Trung Quốc). |
| **OVDP / FVDP (`GPL-2.0+`), FreeDict, các repo Yomitan thiếu `LICENSE`, Mazii/Jdict/CJKI, Forvo, JPod101, Shinmeikai, NHK Audio/Pitch, audio `jlpt.jp`** | Tất cả | Xung đột giấy phép (`GPL-2.0+` không chuyển ngược `CC-BY-SA-4.0`), thiếu `LICENSE`, hoặc độc quyền thương mại. |
| **Tệp mang cờ `NC` hoặc `ND`** | `audio-vocab` | Loại theo **tiêu chí chọn học liệu mở cho phép biên tập và tái phân phối tự do** của dự án *(ghi chú pháp lý: `CC BY-ND 4.0 §2(a)(4)` vẫn cho phép chuyển đổi định dạng kỹ thuật, nhưng dự án vẫn loại `ND` để bảo đảm quyền biên tập học liệu)*. |

---

## 3. Chiến lược gom đa nguồn, khử trùng & khóa an toàn sư phạm

### 3.1. Gói Audio & Pitch (`audio-vocab`, `pitch-*`, `audio-n4-exams`)
- **Khóa chuẩn hóa:** `NFKC`, bỏ ký hiệu giáo trình (`～`, `(に)`, `［を］`), quy `reading` về Hiragana (giữ thêm Katakana cho từ mượn) → `normKey = "${normWord}|${normReading}"`.
- **Tên tệp trong `.tar`:** thống nhất `<id>.opus` (hoặc đồng bộ với `Flashcard.tsx:224` và tách `packId` theo cấp `audio-n4-vocab` / `audio-n3-vocab`), chỉ dùng ký tự ASCII.
- **Quy tắc Pitch cho động từ thể `〜ます` (Minna N4):**
  - Chỉ hiển thị pitch khi khớp đúng **dạng từ + cách đọc** (sửa `VocabularyPage.tsx:349` không tra theo riêng mặt chữ).
  - Với động từ khẳng định lịch sự kết thúc bằng trợ động từ `〜ます` (đọc độc lập chuẩn Tokyo), hạt nhân ở `ま`, giọng hạ sau `ま` → vị trí hạ `[n-1]` (đếm đúng mora, lọc bỏ từ đồng âm như `増す` và câu dài, theo tài liệu OJAD).
  - Khi chỉ có pitch dạng nguyên thể, hiển thị rõ nhãn `Dạng từ điển · 見る [1]`, không gán trực tiếp số pitch nguyên thể lên dạng `〜ます`.
- **Quy tắc tổng hợp VOICEVOX Nemo (nếu bật ở gói tùy chọn ngoài `public-open`):**
  - Giữ `[0]` (*heiban*) trong dữ liệu học; khi gọi API VOICEVOX Nemo (vốn nhận `AccentPhrase.accent` từ `1..moraCount`), đặt `accent = moraCount` cho từ đứng riêng rồi gọi lại API tính cao độ từng mora; kiểm tra phân biệt *heiban* vs *odaka* bằng cụm có trợ từ.
  - Phải qua **nghe duyệt mù 30–50 mẫu khó** (ghi kết quả là *"Mẫu spot-check"*) trước khi bật gói tùy chọn.

### 3.2. Gói WASM Tokenizer (`tokenizer-wasm`) & Nhãn JLPT
- **Chọn artifact & cột dữ liệu:** Ghim hash **UniDic CWJ `2.1.2 kana-accent`** (đối chiếu thêm 3.1.0/3.1.1 trên bài đọc thật). Bắt buộc đọc cột **`kana`** của dạng đang xuất hiện cho furigana, **cấm dùng cột `pron`** (chứa trường âm `ー` như `とーきょー`, `おかーさん`). Kiểm thử bắt buộc: `東京→とうきょう`, `先生→せんせい`, `お母さん→おかあさん`, giữ nguyên `コーヒー`.
- **Khử trùng & vá SUW:**
  - Khử trùng theo `(surface, readingKatakana, baseForm, pos)` và lấy `pitch` từ cột `aType` của UniDic (giữ gói thuần `BSD-3-Clause`).
  - Không lấy `cost` nhỏ nhất giữa UniDic và NAIST-jdic làm trọng tài chéo. Với `tokenizer.worker.ts` hiện dùng longest-match trên `Map<surface, entry>`, nạp thêm danh sách từ ghép giáo trình đã duyệt (`図書館`, `日本語`, `大学生`...) làm mục tra dài; khi gặp Kanji lạ chưa biết cách đọc, để trống `readingHiragana` thay vì trả nguyên mặt chữ Kanji.
- **Tách nhãn JLPT khỏi payload `BSD-3-Clause`:**
  - Nhãn cộng đồng gốc `tanos.co.uk` (`CC-BY`) lưu tách khỏi gói từ điển BSD-3; UI hiển thị `Bài 26 · Minna` trong bài học, `N3 ước tính (Tanos)` khi tra cứu, và bỏ nhãn nếu thiếu căn cứ.
  - Sửa `frontend/src/core/reader/localReader.ts:69-85`: bỏ suy luận ép mọi `minna-*` → `n4` và mọi `dict-ext` → `n3-plus` khi token thiếu nhãn.

### 3.3. Gói KanjiVG & Bộ thủ (`kanjivg-n4`, `kanjivg-n3`, `kanjivg-joyo`)
- **Khóa chuẩn hóa:** `NFC` → `codepointHex` 5 ký tự hex thường (`04e00.svg`). `N4 (118) ∪ N3 (330)` giao đúng 36 chữ → **412** chữ duy nhất; `kanjivg-joyo` đối chiếu tập mã với bảng chính thức **2.136 Jōyō** của Cơ quan Văn hóa Nhật (Bunkacho), nếu gộp thêm chữ giáo trình ngoài bảng thì công bố riêng số lượng bổ sung.
- **Độ phủ & đồng bộ hệ tọa độ viết tay:**
  - Sửa `kanjivg-pack.ts:490-505` đọc động theo `packId` (`n4`, `n3`, `joyo`) và **fail-fast** khi thiếu SVG thay vì bỏ qua im lặng.
  - Đồng bộ chuẩn hóa tọa độ bounding box giữa `kanjivg-pack.ts:189` (đang chia cố định theo `viewBox 109`) và `strokeMatcher.ts:90` (căn theo hộp bao nét vẽ người dùng); bổ sung test bằng SVG thật với nét thuận và nét đảo chiều.
- **Tách gói bộ thủ:** Chỉ dùng **RADKFILE/KRADFILE phần 1** thành gói rời `CC-BY-SA-4.0`, UI gọi là *"Thành phần tra cứu"* và giải thích các ký hiệu Katakana thay thế (`コ`, `マ`, `ノ`, `ン`...).

### 3.4. Gói Từ điển Nhật–Việt 2 lớp (`dict-javi-core`)
- **Khóa chuẩn hóa & ID ổn định:** `NFC` + quy `reading` về Hiragana → `mergeKey = "${word}|${reading}"`; ID `jmd-${ent_seq}` hoặc `wikt-${sha256(mergeKey).slice(0, 10)}`.
- **Thứ tự hiển thị 2 lớp (không pha trộn nghĩa chưa duyệt):**
  1. Nghĩa tiếng Việt đã hiệu đính (bài học nội bộ ở ngữ cảnh bài học; từ TUFS sau khi xác minh khớp mục từ & nghĩa).
  2. Mục Nhật→Việt gốc từ `vi.wiktionary.org` (bỏ đảo chiều `translations[ja]`), gắn nhãn `Nguồn Wiktionary` kèm link mục gốc/phiên bản, giấy phép và điều kiện ShareAlike.
  3. Mở rộng bằng `sensesEn` chuẩn từ **JMdict `common`** (giữ đủ POS, tự/tha động từ, sắc thái), gắn nhãn `Tiếng Anh · JMdict`.
  4. Câu ví dụ song ngữ Nhật–Việt từ **TALPCo (`CC-BY-4.0`)** (tách riêng khỏi `sensesVi`).
- **Hán Việt:** Chỉ dùng **Unihan `kVietnamese`** × **KANJIDIC2 `r_type="vietnam"`** ở cấp **từng chữ Kanji** làm danh sách ứng viên duyệt tay; chỉ gắn nhãn `"Âm Hán Việt"` sau khi xác nhận; không ghép máy móc ở cấp từ ghép.

---

## 4. Quy cách ghi công bắt buộc (`NOTICE`, `AboutPage.tsx`, Tauri allowlist)

- **`NOTICE` (gốc repo):**
  - `KANJIDIC2` (`CC-BY-SA-4.0`): `https://www.edrdg.org/wiki/index.php/KANJIDIC_Project`.
  - `Kanjium` (`CC-BY-SA-4.0`): nêu rõ tệp `accents.txt` (Uros O.).
  - `KanjiVG` (`CC-BY-SA-3.0`): `r20260714`, mô tả chuyển đổi sang JSON stroke paths & radical trees trong `NOTICE-KANJIVG.txt`.
  - `RADKFILE / KRADFILE` phần 1 (`CC-BY-SA-4.0`, nếu bật gói rời): EDRDG / Jim Breen / Michael Raine (không gộp phần 2 của Jim Rose).
  - `dict-javi-core` (`CC-BY-SA-4.0`): JMdict/EDRDG & `scriptin/jmdict-simplified` (`CC-BY-SA-4.0`), TUFS Open Language Resources & TALPCo (`CC-BY-4.0`), `vi.wiktionary.org` & Kaikki.org (`CC-BY-SA-4.0` kèm link mục gốc/phiên bản), Unicode Unihan `kVietnamese` (`Unicode-3.0`).
  - `tokenizer-wasm` (`BSD-3-Clause`): **xóa chữ `IPADIC`**, ghi rõ `UniDic CWJ 2.1.2 kana-accent` (NINJAL) + `NAIST-jdic 0.6.3b` (`BSD-3-Clause`), `Lindera` (`MIT`, v0.5+). Ghi công riêng nhãn JLPT `tanos.co.uk` (`CC-BY`) ngoài payload BSD-3.
  - `audio-vocab`: `Kanji alive` (`CC-BY-4.0`, ghi rõ bộ ghi âm từ ví dụ + chuyển mã Opus), `TUFS` (`CC-BY-4.0`). Nếu bật gói tùy chọn `VOICEVOX Nemo` (ngoài `public-open`), dẫn đầy đủ điều khoản Nemo (`https://voicevox.hiroshiba.jp/nemo/term/`, gồm cấm `機械学習での利用`) và ghi công từng clip trong `CREDITS-AUDIO.json`.
- **`AboutPage.tsx` & Tauri `opener:allow-open-url`:** mọi URL mới thêm vào `AboutPage.tsx` bắt buộc đồng bộ trong CẢ HAI tệp `desktop/src-tauri/capabilities/default.json` và `mobile/src-tauri/capabilities/default.json`.

---

## 5. Danh sách sửa mã nguồn bắt buộc trước khi chạy đóng gói thật

1. **`infra/scripts/src/packs.ts` & `.github/workflows/web-deploy.yml`:** tách 2 profile `public-open` (mặc định CI/deploy) và `personal-study` (chỉ bật cục bộ); CI fail-fast nếu xuất hiện tài nguyên ngoài danh sách `public-open`.
2. **`infra/scripts/src/build-audio-packs.ts` & `frontend/src/components/vocabulary/Flashcard.tsx:221-226`:** thống nhất `entryKey` (`<id>.opus`), bỏ hardcode `audio-n4-vocab` cho N3, fail-fast khi thiếu thư mục nguồn, đo `durationSec` bằng `ffprobe`, sửa cắt tên tar `> 100` byte theo `Buffer.byteLength`, xuất `CREDITS-AUDIO.json`.
3. **`infra/scripts/src/build-pitch-pack.ts` & `frontend/src/pages/VocabularyPage.tsx:349`:** chỉ tra pitch theo đúng `word|reading` (không fallback theo riêng mặt chữ), áp quy tắc OJAD `[n-1]` cho động từ `〜ます` khẳng định lịch sự, hiển thị rõ `Dạng từ điển · <word> [<n>]` khi chỉ biết nguyên thể.
4. **`infra/scripts/src/dict-pack.ts` & `frontend/src/core/dictionary/{types,validate,search}.ts`:**
   - Nâng schema có phiên bản hỗ trợ `sensesVi` + `sensesEn` (ít nhất 1 ngôn ngữ, ghi nguồn tới từng nghĩa).
   - Sửa `dict-pack.ts:260` trả `chưa đo` thay vì `1` khi `minnaOverlapCount === 0`; tách 3 phép đo (độ phủ N4/N3, số nghĩa người duyệt, độ đúng mẫu phân tầng); tiền lọc ở cấp từng nghĩa.
   - Sửa `search.ts:172,229` đưa khớp chính xác đứng trước tiền tố và đo p95 thật trên gói đầu ra.
5. **`infra/scripts/src/tokenizer-pack.ts`, `tokenizer.worker.ts` & `frontend/src/core/reader/localReader.ts:69-85`:**
   - Đọc trực tiếp CSV `UniDic CWJ 2.1.2 kana-accent` (khóa cột `kana`, lấy `aType`, ghim hash), bỏ chữ `IPADIC` trong `NOTICE_TOKENIZER_BSD3_TEXT`, tách nhãn Tanos khỏi payload BSD-3.
   - Bỏ suy luận ép `minna-* → n4` và `dict-ext → n3-plus` trong `localReader.ts:69-85`; để trống cách đọc khi gặp Kanji lạ thay vì trả nguyên mặt chữ.
6. **`infra/scripts/src/kanjivg-pack.ts` & `frontend/src/core/kanji/strokeMatcher.ts:90`:**
   - Sửa `kanjivg-pack.ts:495` đọc động N4/N3/Jōyō và fail-fast khi thiếu SVG.
   - Đồng bộ chuẩn hóa tọa độ bounding box giữa `kanjivg-pack.ts:189` và `strokeMatcher.ts:90`; bổ sung test trên SVG thật (nét thuận & nét đảo chiều).
7. **`infra/scripts/src/import-n3.ts` & `infra/dataset_n3/jsonl/`:** chuẩn hóa 31 biến thể `word_type` ở bước import (giữ nhãn gốc & đa chức năng) và sửa `mock-07` Q1 trong `doc_hieu.jsonl` thành `①「それ」は何を指すか。` (`answerIndex: 3`).
