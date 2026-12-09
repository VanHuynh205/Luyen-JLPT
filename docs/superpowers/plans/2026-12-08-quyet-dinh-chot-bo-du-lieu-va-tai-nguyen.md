# Quyết định chốt Bộ dữ liệu & Tài nguyên học liệu (Đồng thuận Gemini × GPT 6.2 Astra High)

- **Ngày chốt:** 2026-12-08
- **Tài liệu liên quan:**
  - Kế hoạch nguồn dữ liệu đã hiệu đính: [2026-12-07-nguon-du-lieu-goi-mo-rong.md](./2026-12-07-nguon-du-lieu-goi-mo-rong.md)
  - Báo cáo kiểm chứng uy tín Đợt 3: [2026-12-08-kiem-chung-uy-tin-nguon-hoc-lieu.md](./2026-12-08-kiem-chung-uy-tin-nguon-hoc-lieu.md)
- **Quy trình thẩm định:** Kiểm toán 5 nhánh song song (Đợt 3) → Phản biện Vòng 1 với **GPT 6.2 Astra High** (`codex exec`, `model="gpt-6.2-astra"`, `reasoning="high"`, `--sandbox read-only`) → Xác minh độc lập lại từng luận điểm bằng mã nguồn và nguồn sơ cấp → Phản biện & Chốt đồng thuận Vòng 2 với GPT 6.2 Astra High.
- **Trạng thái:** **Đã chốt quyết định chọn nguồn & kiến trúc dữ liệu.** Việc duyệt phát hành thực tế cho từng gói vẫn phụ thuộc vào kiểm chứng trên bản build `.tar`/WASM thật và nghe duyệt mẫu (chưa chạy trong lượt chỉ đọc này).

---

## 1. Tóm tắt 2 vòng phản biện với GPT 6.2 Astra High

### Những điểm đã tiếp thu và xác minh độc lập từ GPT 6.2 Astra High
1. **Tách thang đánh giá thành 3 trục độc lập** thay vì gộp chung 1 điểm A/B/C: **(1) Chất lượng sư phạm của nguồn gốc**, **(2) Quyền phân phối**, và **(3) Mức kiểm chứng thực tế trên sản phẩm**.
2. **Sửa căn cứ pháp lý & thực chứng:**
   - Bỏ nhận định sai *"CC BY-ND cấm chuyển mã sang Opus"* (`CC BY-ND 4.0 §2(a)(4)` cho phép chuyển đổi định dạng kỹ thuật); giữ việc loại `ND` theo tiêu chí chọn học liệu mở cho phép biên tập của dự án.
   - Bỏ con số chưa đo *"30–50% lỗi"* ở cầu nối tiếng Anh; chặn cầu nối tự động dựa trên bản chất đa nghĩa (polysemy drift) và mất ranh giới tự/tha động từ, kính ngữ.
   - Xác minh `KANJIDIC2` **có** `reading r_type="vietnam"`, nhưng cả Unihan `kVietnamese` (trạng thái *provisional*) và KANJIDIC2 đều chỉ là ứng viên đọc Quốc ngữ — bắt buộc giữ bước duyệt tay trước khi gắn nhãn `"Âm Hán Việt"`.
   - Xác minh `RADKFILE2/KRADFILE2` (Jim Rose) có điều khoản riêng, không gộp chung nhãn `CC-BY-SA-4.0` với `RADKFILE/KRADFILE` phần 1.
   - Sửa phạm vi điều khoản `VOICEVOX Nemo`: câu cấm `機械学習での利用` bao quát mọi việc sử dụng trong học máy (rộng hơn riêng *huấn luyện* ML), kèm điều khoản dừng công bố → xếp Nemo vào nhóm **"Có điều kiện"**, **ngoài** cấu hình `public-open`.
3. **Bổ sung nguồn mở học thuật chất lượng cao bị sót ở Đợt 2–3:**
   - **TUFS Open Language Resources** và **TALPCo** (Đại học Ngoại ngữ Tokyo, `CC-BY-4.0`) cho từ vựng cơ bản, câu ví dụ song ngữ Nhật–Việt và bản thu MP3 bản xứ (tách riêng: TALPCo dùng cho câu ví dụ, chỉ đưa vào `sensesVi` khi xác minh đúng mục từ và nghĩa).
4. **Phát hiện 6 lỗ hổng thực chứng trực tiếp trong mã nguồn hiện hành:**
   - `frontend/src/components/vocabulary/Flashcard.tsx:221-226`: cố định `packId="audio-n4-vocab"` và yêu cầu `entryKey="${word.id}.opus"` (không phải `vocab/<id>.opus`).
   - `infra/scripts/src/dict-pack.ts:260-264`: trả `minnaCrossCheckPassRate = 1` ngay cả khi `minnaOverlapCount === 0`.
   - `frontend/src/core/dictionary/search.ts:172,229`: khớp tiền tố nội bộ (600 điểm) đứng trên khớp chính xác gói ngoài (400 điểm).
   - `frontend/src/core/reader/localReader.ts:69-85`: tự ép mọi `minna-*` → `n4` và mọi `dict-ext` → `n3-plus` khi token thiếu nhãn.
   - `infra/scripts/src/kanjivg-pack.ts:189` vs `frontend/src/core/kanji/strokeMatcher.ts:90`: lệch hệ quy chiếu tọa độ (`viewBox 109` cố định vs bounding box của nét người viết).
   - `infra/scripts/src/packs.ts:60-74`: chỉ cần tồn tại `infra/content/n3/VERSION` là build mặc định đã đưa N3 vào `frontend/public/packs/`.

### Những điểm đã thống nhất dứt điểm ở Vòng 2
- **Tách cứng 2 cấu hình đóng gói `public-open` vs `personal-study`**, áp dụng cho cả kho Git chia sẻ, web deploy, Tauri và GitHub Releases (CI phải dừng nếu phát hiện tài nguyên ngoài danh sách cho phép của `public-open`, kể cả file còn sót từ build cá nhân).
- **Duyệt quyền ở cấp từng tệp (artifact-level)** cho Kanjium (`accents.txt`) và Kanji alive (bộ ghi âm ví dụ), gắn đầy đủ liên kết nguồn/phiên bản/ShareAlike cho `Nguồn Wiktionary`.
- **Chốt quy tắc ngữ âm & tổng hợp:**
  - Động từ thể `〜ます` khẳng định lịch sự (độc lập, chuẩn Tokyo): hạt nhân ở `ま`, vị trí hạ `[n-1]` (theo tài liệu OJAD, đếm đúng mora và loại trừ đồng âm/câu). Nếu chỉ biết dạng nguyên thể, hiện rõ `Dạng từ điển · 見る [1]`.
  - Khi tổng hợp `heiban` `[0]` trên VOICEVOX Nemo (từ đứng riêng): giữ `[0]` trong dữ liệu học, đặt `AccentPhrase.accent = moraCount` rồi gọi lại API tính cao độ mora; kiểm tra phân biệt heiban vs odaka bằng cụm có trợ từ.

---

## 2. Hai cấu hình đóng gói bắt buộc (`public-open` vs `personal-study`)

| Tiêu chí | `public-open` *(Mặc định cho Git công khai, Web deploy công khai, GitHub Releases)* | `personal-study` *(Chỉ bật cục bộ trên máy cá nhân qua cờ tường minh)* |
| --- | --- | --- |
| **Mục đích** | Phân phối mở hợp pháp 100%, tương thích `AGPL-3.0-only` (gói dữ liệu tách rời) và `AD-18` (0% AI cloud). | Phục vụ chủ dự án tự học cá nhân từ tài liệu PDF/audio sẵn có trên máy, **không** đưa lên CDN/Releases công khai. |
| **Nội dung lõi** | Chỉ nội dung tự biên soạn hoặc tài nguyên mở đã xác minh (`TUFS`, `TALPCo`, bộ tự soạn). | Bao gồm dữ liệu chuyển đổi nội bộ (N4 Minna, 9 đề N4, 4 sách N3 trong `infra/dataset_n3/`). |
| **Gói mở rộng** | `kanjivg-*` (`CC-BY-SA-3.0`), `radicals-edrdg` phần 1 (`CC-BY-SA-4.0`), `dict-javi-core` (`CC-BY-SA-4.0`), `tokenizer-wasm` (`BSD-3-Clause`), `pitch-*` (`CC-BY-SA-4.0`), `audio-vocab` tầng 1 (`Kanji alive` + `TUFS` `CC-BY-4.0`). | Thêm các gói nhóm kín/có điều kiện: `audio-n4-exams` (6 băng N4 chỉ khi chủ máy tự dùng cục bộ) và gói tùy chọn `VOICEVOX Nemo` (sau khi nghe duyệt mù 30–50 mẫu). |
| **Cổng CI** | Fail-fast nếu `frontend/public/packs/` hoặc gói build chứa bất kỳ tài nguyên nào ngoài danh sách cho phép của `public-open`. | Không chạy trên workflow deploy công khai. |

---

## 3. Bảng chốt cuối cùng bộ dữ liệu & tài nguyên đáng tin cậy nhất (3 trục độc lập)

| Nhóm gói | Tài nguyên được chốt | Trục 1: Sư phạm | Trục 2: Quyền phân phối | Trục 3: Kiểm chứng hiện tại | Phạm vi & Khóa an toàn bắt buộc |
| --- | --- | :---: | --- | --- | --- |
| **Kanji & Nét viết** | **KanjiVG `r20260714`** (`kanjivg-20260714-main.zip`) | **A** | Mở sạch (`CC-BY-SA-3.0`, tách khỏi `AGPL-3.0-only`) | Đã xác minh release & số chữ (N4 118, N3 330, giao 36) | Chặn thiếu SVG (fail-fast); đồng bộ bounding box giữa `kanjivg-pack.ts` và `strokeMatcher.ts`; thử SVG thật trước khi phát hành. |
| **Lọc Jōyō (build-time)** | **KANJIDIC2** (`edrdg.org`, `<grade>` 1–6, 8) đối chiếu bảng 2.136 Jōyō của Bunkacho | **A** | Mở sạch (`CC-BY-SA-4.0`, chỉ dùng ở build-time) | Đã xác minh đặc tả | **Cấm** đọc `<jlpt>` (hệ cũ 4 cấp 1–4); không trộn trường dữ liệu vào `kanjivg-*.json.gz`. |
| **Bộ thủ tra cứu (tùy chọn)** | **RADKFILE / KRADFILE phần 1** (EDRDG) | **B+** | Mở sạch (`CC-BY-SA-4.0`, tách gói rời) | Đã xác minh phần 1 | **Bỏ phần 2** (`RADKFILE2/KRADFILE2`, Jim Rose) cho tới khi xác minh riêng điều khoản; UI ghi *"Thành phần tra cứu"* (253 thành phần ≠ 214 bộ thủ Khang Hi). |
| **Từ điển — Xương sống** | **JMdict / EDRDG** (`scriptin/jmdict-simplified`) | **A** | Mở sạch (`CC-BY-SA-4.0`) | Đã xác minh schema & nguồn | Cung cấp `word`, `reading`, `POS`, `vi/vt`, `sensesEn`; hiển thị nhãn `Tiếng Anh · JMdict` khi chưa có nghĩa Việt. |
| **Từ điển — Nghĩa Việt & Ví dụ mở** | **TUFS Open Language Resources** + **TALPCo** (ĐH Ngoại ngữ Tokyo) | **A-** | Mở sạch (`CC-BY-4.0`, tương thích `CC-BY-SA-4.0`) | Đã xác minh nguồn & giấy phép; *chưa đo độ phủ N4/N3* | Dùng **TALPCo** cho câu ví dụ Nhật–Việt; chỉ đưa nghĩa từ TUFS vào `sensesVi` sau khi xác minh khớp đúng mục từ & nghĩa. |
| **Từ điển — Bổ sung Nhật→Việt** | **Kaikki / `vi.wiktionary.org`** (chỉ mục Nhật→Việt gốc) | **B** | Mở sạch (`CC-BY-SA-4.0`) | Đã đo 8.856 mục sạch (phủ 3,3% N4 / 2,5% N3) | Bỏ đảo chiều `translations[ja]`; gắn nhãn `Nguồn Wiktionary` kèm link mục gốc/phiên bản, giấy phép, ghi chú chỉnh sửa & ShareAlike. |
| **Hán Việt** | Dữ liệu giáo trình đã duyệt + ứng viên đối chiếu **Unicode Unihan `kVietnamese`** × **KANJIDIC2 `r_type="vietnam"`** | **B** *(trước duyệt)* → **A** *(sau duyệt)* | Mở sạch (`Unicode-3.0` + `CC-BY-SA-4.0`) | Đã xác minh đặc tả | Chỉ dùng ở cấp **từng chữ Kanji** làm ứng viên; **bắt buộc duyệt tay** trước khi gắn nhãn `"Âm Hán Việt"`; cấm ghép máy móc cho *kunyomi*/*ateji*. |
| **Tokenizer (WASM / Worker)** | **NINJAL UniDic CWJ `2.1.2 kana-accent`** *(ghim hash)* + bổ trợ từ ghép **NAIST-jdic `0.6.3b`** + engine **Lindera (`MIT`)** cho v0.5+ | **A** *(có điều kiện)* | Mở sạch (`BSD-3-Clause`, tách khỏi `CC-BY-SA-4.0`) | Đã kiểm mã `tokenizer.worker.ts` & `dicrc`; *chưa đo benchmark gói thật* | Khóa cứng cột **`kana`** cho furigana (**cấm `pron`**); giữ từ ghép giáo trình làm mục tra dài; không so sánh `cost` chéo giữa UniDic và NAIST-jdic; không trộn Kanjium/JMdict vào payload BSD-3. |
| **Nhãn cấp độ JLPT** | Giáo trình nội bộ (bài học) + **Tanos (`tanos.co.uk`)** *(tách khỏi payload BSD-3)* | **B- / C+** | Có điều kiện (`CC-BY` gốc Tanos, tách riêng khỏi `BSD-3-Clause`) | Đã xác minh nguồn gốc | Hiển thị `Bài X · Minna` trong bài học, `N3 ước tính (Tanos)` khi tra cứu; sửa `localReader.ts:69-85` bỏ ép `minna-* → n4` và `dict-ext → n3-plus`. |
| **Pitch Accent** | **Kanjium `accents.txt`** (duyệt riêng tệp) + **NINJAL UniDic `aType`** + **Wiktionary Pitch** *(lọc cứng Tokyo)* | **A-** | Mở sạch (`CC-BY-SA-4.0` cho gói `pitch-*`; `BSD-3-Clause` cho `aType` trong tokenizer) | Đã xác minh nguồn & kiểm mã `pitch.ts` | Chỉ hiện pitch đúng **dạng từ + cách đọc** (không tra theo riêng mặt chữ); động từ `〜ます` tính `[n-1]` theo quy tắc OJAD (sau đếm mora & lọc đồng âm); nếu chỉ có nguyên thể hiện rõ `Dạng từ điển · 見る [1]`. |
| **Audio Từ vựng — Tầng 1** | **Kanji alive** *(duyệt riêng bộ ghi âm ví dụ, khớp cả chữ + đọc)* + **TUFS MP3** *(đối chiếu ngôn ngữ/cách đọc/dạng từ)* + **Web Speech cục bộ** (`localService === true`) | **A** *(clip khớp)* | Mở sạch (`CC-BY-4.0`) | Đã xác minh nguồn; *chưa đo độ phủ thực tế trên N4/N3* | Web Speech cục bộ chỉ tính là khả năng phát trên thiết bị, không tính vào số mục có clip đóng gói. |
| **Audio Từ vựng — Tầng 2 (tùy chọn)** | **VOICEVOX Nemo** *(chạy trên máy build, không nhúng engine/model vào Tauri)* | **Chưa chốt** *(chờ nghe duyệt mù 30–50 mẫu)* | **Có điều kiện** (ngoài `public-open`; cấm `機械学習での利用`, có quyền yêu cầu dừng công bố) | Chưa nghe duyệt mù | Ghi giấy phép riêng từng clip trong `CREDITS-AUDIO.json` + dẫn toàn bộ điều khoản Nemo; giữ `[0]` trong data học, đặt `AccentPhrase.accent = moraCount` rồi tính lại cao độ mora khi tổng hợp; kiểm tra heiban vs odaka bằng cụm có trợ từ. |
| **Choukai N3** | **Tự biên soạn 5 dạng bài mô phỏng N3** (gồm hình minh họa cho dạng phản xạ tình huống) | **A** *(sau duyệt sư phạm)* | Mở sạch (bản quyền dự án) | Chưa biên soạn | Ghi rõ *"Bài luyện mô phỏng N3"*; chỉ đặt liên kết ngoài tới đề mẫu chính thức `jlpt.jp`. |
| **4 sách PDF N3 & 6 băng N4** | `infra/dataset_n3/` (880 vocab, 330 kanji, 801 compounds, 180 grammar, 37 reading) & 6 tệp audio N4 | **A / B+** *(sách gốc)* · **Mẫu spot-check** *(dữ liệu trích)* | **Chưa chứng minh quyền phân phối** | Đã kiểm cấu trúc 100% + spot-check 20 mẫu (13/13 câu đọc đúng) | Chỉ thuộc profile **`personal-study`**; không đưa vào `public-open` nếu chưa có văn bản cấp quyền. Giữ nguyên ID & khoảng trống `p.90` (`k274→k281`), chuẩn hóa 31 biến thể `word_type`, sửa `mock-07` Q1 thành `①「それ」は何を指すか。`. |

### Các nguồn đã thống nhất LOẠI / CHẶN khỏi bản chính thức
- **Cầu nối tự động `JMdict × en.wiktionary` (`en → ja ∩ vi`) & dịch máy phái sinh** vào `sensesVi` (rủi ro sai nghĩa đa nghĩa, mất tự/tha động từ & kính ngữ).
- **`trungnt2910/KanjiDictVN`** (chưa chứng minh được quyền phân phối phần Hán Việt từ `hvdic.thivien.net`).
- **Kokoro-82M** làm TTS mặc định (5 giọng Nhật tự chấm C+..C–, lỗi chuỗi ngắn `< 20` token) và **Open JTalk + HTS Voice Mei** (quá máy móc).
- **Tatoeba `vi-ja` và Tatoeba Audio mặc định** (tỷ lệ lớn câu Nhật từ Tanaka Corpus cũ, bản dịch bắc cầu qua tiếng Anh, giọng không đồng đều).
- **Lazidi** khỏi pipeline tự động (chưa xác minh kho bulk export công khai).
- **MeCab IPADIC** (không phải SPDX `BSD-3-Clause`), **SudachiDict** (`Apache-2.0`), **AnimCJK / MakeMeAHanzi** (`Arphic/LGPL`), **OVDP** (`GPL-2.0+`), **Forvo / JPod101 / Shinmeikai / NHK / Mazii / audio `jlpt.jp`**, các repo Yomitan thiếu `LICENSE`, và bản ghi mang cờ `NC`/`ND` (loại theo tiêu chí chọn học liệu mở cho phép biên tập của dự án).

---

## 4. Checklist sửa kỹ thuật bắt buộc trước khi chạy đóng gói thật

1. **Tách Profile & Cổng CI (`infra/scripts/src/packs.ts`, `.github/workflows/web-deploy.yml`):** thêm cờ profile `public-open` (mặc định trên CI/deploy) vs `personal-study` (chỉ bật cục bộ); CI fail ngay nếu có tệp ngoài danh sách `public-open`.
2. **Audio & Pitch (`infra/scripts/src/build-audio-packs.ts`, `build-pitch-pack.ts`, `frontend/src/components/vocabulary/Flashcard.tsx:221-226`, `VocabularyPage.tsx:349`):**
   - Thống nhất `entryKey` (`<id>.opus` vs `vocab/<id>.opus`) và bỏ hardcode `audio-n4-vocab` cho N3.
   - Không bỏ qua im lặng thư mục nguồn thiếu; đo `durationSec` bằng `ffprobe`; sửa cắt tên tar `> 100` byte theo `Buffer.byteLength`.
   - Sửa `VocabularyPage.tsx:349` không tra pitch theo riêng mặt chữ; hỗ trợ hiển thị `Dạng từ điển · <word> [<n>]` khi thiếu pitch dạng biến thể.
3. **Từ điển 2 lớp (`infra/scripts/src/dict-pack.ts`, `frontend/src/core/dictionary/{types,validate,search}.ts`):**
   - Nâng schema có phiên bản hỗ trợ `sensesVi` + `sensesEn` (ít nhất 1 ngôn ngữ, ghi nguồn tới từng nghĩa).
   - Sửa `dict-pack.ts:260` trả `chưa đo` thay vì `1` khi `minnaOverlapCount === 0`; tách 3 chỉ số đo (độ phủ N4/N3, số nghĩa người duyệt, độ đúng mẫu phân tầng).
   - Sửa `search.ts:172,229` ưu tiên exact-match trước prefix khi tra cứu và đo p95 thật trên gói đầu ra.
4. **Tokenizer & Reader (`infra/scripts/src/tokenizer-pack.ts`, `frontend/src/adapters/worker-bridge/tokenizer.worker.ts`, `frontend/src/core/reader/localReader.ts:69-85`):**
   - Ghim hash `UniDic CWJ 2.1.2 kana-accent`, đọc cột `kana` (cấm `pron`), tách nhãn `Tanos` khỏi payload `BSD-3-Clause`, thêm từ ghép giáo trình đã duyệt làm mục tra dài.
   - Sửa `localReader.ts:69-85` bỏ suy luận ép `minna-* → n4` và `dict-ext → n3-plus`; để trống cách đọc khi gặp Kanji lạ thay vì trả nguyên mặt chữ Kanji.
5. **KanjiVG & Handwriting (`infra/scripts/src/kanjivg-pack.ts:189,490,501`, `frontend/src/core/kanji/strokeMatcher.ts:90`):**
   - Sửa `resolveTargetKanji` đọc động N4/N3/Jōyō và fail-fast khi thiếu SVG.
   - Đồng bộ chuẩn hóa tọa độ bounding box giữa `kanjivg-pack.ts` và `strokeMatcher.ts`, bổ sung test với SVG thật (nét thuận vs nét đảo chiều).
6. **Hiệu đính dữ liệu N3 nội bộ (`infra/scripts/src/import-n3.ts`, `infra/dataset_n3/jsonl/`):**
   - Chuẩn hóa 31 biến thể `word_type` ở bước import (bảo toàn nhãn gốc và đa chức năng), sửa câu hỏi `mock-07` Q1 thành `①「それ」は何を指すか。` (`answerIndex: 3`).
