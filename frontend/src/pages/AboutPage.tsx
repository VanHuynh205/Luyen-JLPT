import { nativeReleases } from "@/adapters/native/androidUpdate";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { isTauri } from "@tauri-apps/api/core";
import type { ReactNode } from "react";
import { toast } from "sonner";

function ExternalLink({
  href,
  children,
}: { href: string; children: ReactNode }) {
  return (
    <a
      className="inline-flex min-h-11 items-center text-primary underline underline-offset-4"
      href={href}
      target="_blank"
      rel="noreferrer"
      onClick={(event) => {
        if (!isTauri()) return;
        event.preventDefault();
        void import("@tauri-apps/plugin-opener")
          .then(({ openUrl }) => openUrl(href))
          .catch(() => toast.error("Không mở được liên kết."));
      }}
    >
      {children}
    </a>
  );
}

export default function AboutPage() {
  return (
    <section
      data-ocid="about.page"
      className="mx-auto max-w-3xl space-y-6 px-4 py-8 md:px-6 md:py-14"
    >
      <div className="washi-header-panel space-y-2 p-5 md:p-6">
        <h1 className="font-display text-3xl font-semibold md:text-4xl">
          Giới thiệu
        </h1>
        <p className="text-muted-foreground">
          Ôn JLPT giúp bạn học từ vựng, kanji, ngữ pháp và đọc hiểu N4.
        </p>
      </div>
      <Card className="rounded-xl shadow-subtle">
        <CardHeader>
          <CardTitle>Nguồn dữ liệu</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 leading-relaxed">
          <p>
            Âm On, âm Kun và tra cứu bộ thủ kanji sử dụng KANJIDIC2 cùng
            RADKFILE/KRADFILE phần 1 của Electronic Dictionary Research and
            Development Group (EDRDG) theo giấy phép CC BY-SA 4.0. Dữ liệu đọc
            âm Hán Việt tham chiếu thêm trường <code>kVietnamese</code> của
            Unicode Unihan.
          </p>
          <p>
            Gói từ điển mở rộng Nhật – Việt (tùy chọn tải rời) sử dụng dữ liệu
            JMdict/EDICT (EDRDG) qua bản dựng jmdict-simplified cùng mục từ
            tiếng Việt từ vi.wiktionary.org và Kaikki theo giấy phép CC BY-SA
            4.0.
          </p>
          <p>
            Từ vựng, ví dụ ngữ cảnh và học liệu kanji nguồn mở sử dụng TUFS Open
            Language Resources, TALPCo và Kanji alive theo giấy phép CC BY 4.0.
            Danh sách phân cấp từ vựng/kanji Tanos JLPT dùng riêng theo giấy
            phép CC-BY (tách biệt khỏi nhóm BSD-3-Clause).
          </p>
          <p>
            Dữ liệu trọng âm cao độ (Pitch Accent) sử dụng tệp{" "}
            <code>accents.txt</code> từ dự án Kanjium theo giấy phép CC BY-SA
            4.0.
          </p>
          <p>
            Dữ liệu thứ tự nét viết và phân tách bộ thủ Kanji lấy từ dự án
            KanjiVG bản <code>r20260714</code> của Ulrich Apel theo giấy phép CC
            BY-SA 3.0, được phân phối dưới dạng gói dữ liệu tùy chọn tách rời
            khỏi mã nguồn ứng dụng.
          </p>
          <p>
            Gói tách từ hình thái học tiếng Nhật ngoại tuyến (tùy chọn tải rời)
            sử dụng NINJAL UniDic CWJ 2.1.2 và NAIST-jdic 0.6.3b phát hành theo
            giấy phép BSD-3-Clause.
          </p>
          <p>
            Tài nguyên 3D nền (texture đường đá <code>stone_pavers</code> của
            Amal Kumar cùng môi trường HDRI <code>greenwich_park</code> của
            Andreas Mischok và <code>moonlit_golf</code> của Greg Zaal) lấy từ
            Poly Haven theo giấy phép CC0 1.0 Public Domain, được đóng gói cục
            bộ hoàn toàn ngoại tuyến.
          </p>
          <p>
            Âm thanh tổng hợp VOICEVOX Nemo không được phân phối trong bản dựng{" "}
            <code>public-open</code>.
          </p>
          <div className="flex flex-wrap gap-x-6 gap-y-1">
            <ExternalLink href="https://www.edrdg.org/wiki/index.php/KANJIDIC_Project">
              Nguồn KANJIDIC2
            </ExternalLink>
            <ExternalLink href="https://www.edrdg.org/wiki/index.php/JMdict-EDICT_Dictionary_Project">
              Nguồn JMdict/EDICT (EDRDG)
            </ExternalLink>
            <ExternalLink href="https://github.com/scriptin/jmdict-simplified">
              Nguồn jmdict-simplified
            </ExternalLink>
            <ExternalLink href="https://malindo.aa-ken.jp/TUFSOpenLgResources.html">
              Nguồn TUFS Open Language Resources
            </ExternalLink>
            <ExternalLink href="https://github.com/matbahasa/TALPCo">
              Nguồn TALPCo
            </ExternalLink>
            <ExternalLink href="https://github.com/kanjialive/kanji-data-media">
              Nguồn Kanji alive
            </ExternalLink>
            <ExternalLink href="https://github.com/mifunetoshiro/kanjium">
              Nguồn Kanjium (accents.txt)
            </ExternalLink>
            <ExternalLink href="https://kanjivg.tagaini.net/">
              Nguồn KanjiVG (Ulrich Apel)
            </ExternalLink>
            <ExternalLink href="https://www.edrdg.org/pub/Nihongo/">
              Nguồn RADKFILE/KRADFILE (EDRDG)
            </ExternalLink>
            <ExternalLink href="https://vi.wiktionary.org/">
              Nguồn vi.wiktionary.org
            </ExternalLink>
            <ExternalLink href="https://kaikki.org/viwiktionary/">
              Nguồn Kaikki (viwiktionary)
            </ExternalLink>
            <ExternalLink href="https://clrd.ninjal.ac.jp/unidic/">
              Nguồn NINJAL UniDic
            </ExternalLink>
            <ExternalLink href="https://www.unicode.org/reports/tr38/#kVietnamese">
              Nguồn Unicode Unihan (kVietnamese)
            </ExternalLink>
            <ExternalLink href="https://www.tanos.co.uk/jlpt/">
              Nguồn Tanos JLPT
            </ExternalLink>
            <ExternalLink href="https://creativecommons.org/licenses/by-sa/4.0/">
              Giấy phép CC BY-SA 4.0
            </ExternalLink>
            <ExternalLink href="https://creativecommons.org/licenses/by-sa/3.0/">
              Giấy phép CC BY-SA 3.0
            </ExternalLink>
            <ExternalLink href="https://polyhaven.com/">
              Nguồn Poly Haven (CC0)
            </ExternalLink>
            <ExternalLink href="https://creativecommons.org/publicdomain/zero/1.0/">
              Giấy phép CC0 1.0
            </ExternalLink>
            <ExternalLink href="https://creativecommons.org/licenses/by/4.0/">
              Giấy phép CC BY 4.0
            </ExternalLink>
          </div>
        </CardContent>
      </Card>
      <Card className="rounded-xl shadow-subtle">
        <CardHeader>
          <CardTitle>Cài app trực tiếp</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 leading-relaxed">
          <p>
            Windows: tải bộ cài <code>.exe</code> từ trang phát hành. Nếu
            SmartScreen hiện cảnh báo, hãy xác minh nguồn trước khi chọn Thông
            tin thêm, rồi Vẫn chạy.
          </p>
          <p>
            Android: tải bộ cài <code>.apk</code> từ trang phát hành. Chỉ cho
            phép cài từ ứng dụng dùng để mở bộ cài, rồi tắt quyền sau khi cài.
          </p>
          <p>
            iOS: dùng iOS Simulator trên macOS để thử. Không có bản App Store.
          </p>
          <ExternalLink href={nativeReleases}>Mở trang phát hành</ExternalLink>
        </CardContent>
      </Card>
    </section>
  );
}
