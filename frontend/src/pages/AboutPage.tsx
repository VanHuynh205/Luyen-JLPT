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
      <div className="space-y-2">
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
            Âm On và Kun của kanji lấy từ KANJIDIC2 của Electronic Dictionary
            Research and Development Group. Ứng dụng hiển thị phần dữ liệu này
            trong Gói N4 theo giấy phép CC BY-SA 4.0.
          </p>
          <p>
            Dữ liệu trọng âm cao độ (Pitch Accent) sử dụng từ dự án Kanjium theo
            giấy phép CC BY-SA 4.0.
          </p>
          <p>
            Dữ liệu thứ tự nét viết và phân tách bộ thủ Kanji lấy từ dự án
            KanjiVG của Ulrich Apel theo giấy phép CC BY-SA 3.0, được phân phối
            dưới dạng gói dữ liệu tùy chọn tách rời khỏi mã nguồn ứng dụng.
          </p>
          <p>
            Gói từ điển mở rộng Nhật – Việt (tùy chọn tải rời) sử dụng dữ liệu
            từ dự án JMdict/EDICT của Electronic Dictionary Research and
            Development Group (EDRDG) theo giấy phép CC BY-SA 4.0.
          </p>
          <p>
            Gói tách từ hình thái học tiếng Nhật ngoại tuyến (tùy chọn tải rời)
            sử dụng từ điển IPADIC/UniDic phát hành theo giấy phép BSD-3-Clause.
          </p>
          <div className="flex flex-wrap gap-x-6 gap-y-1">
            <ExternalLink href="https://www.edrdg.org/wiki/KANJIDIC_Project.html">
              Nguồn KANJIDIC2
            </ExternalLink>
            <ExternalLink href="https://www.edrdg.org/wiki/index.php/JMdict-EDICT_Dictionary_Project">
              Nguồn JMdict/EDICT (EDRDG)
            </ExternalLink>
            <ExternalLink href="https://github.com/mifunetoshiro/kanjium">
              Nguồn Kanjium (Pitch Accent)
            </ExternalLink>
            <ExternalLink href="https://creativecommons.org/licenses/by-sa/4.0/">
              Giấy phép CC BY-SA 4.0
            </ExternalLink>
            <ExternalLink href="https://kanjivg.tagaini.net/">
              Nguồn KanjiVG (Ulrich Apel)
            </ExternalLink>
            <ExternalLink href="https://creativecommons.org/licenses/by-sa/3.0/">
              Giấy phép CC BY-SA 3.0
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
