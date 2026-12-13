import { SpeakButton } from "@/components/audio/SpeakButton";
import { Button } from "@/components/ui/button";
import { type WordClass, conjugateJapanese } from "@/core/japanese/conjugate";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, ExternalLink } from "lucide-react";

export interface ConjugationDrawerProps {
  word: string;
  reading: string;
  wordClass: WordClass;
  onClose: () => void;
}

const WORD_CLASS_LABELS: Record<WordClass, string> = {
  v1: "Động từ nhóm I (Godan)",
  v2: "Động từ nhóm II (Ichidan)",
  "v3-suru": "Động từ nhóm III (する)",
  "v3-kuru": "Động từ nhóm III (来る)",
  "adj-i": "Tính từ đuôi い",
  "adj-na": "Tính từ đuôi な",
};

export function ConjugationDrawer({
  word,
  reading,
  wordClass,
  onClose,
}: ConjugationDrawerProps) {
  const rows = conjugateJapanese(word, reading, wordClass);

  return (
    <div data-ocid="dictionary.conjugation_drawer" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            className="min-h-11 gap-1.5"
            data-ocid="dictionary.conjugation.back_button"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            Quay lại
          </Button>
          <div>
            <p className="font-jp-sans text-lg font-semibold" lang="ja">
              {word}
              {reading && reading !== word && (
                <span className="ml-2 text-sm font-normal text-muted-foreground">
                  ({reading})
                </span>
              )}
            </p>
            <p className="text-xs text-muted-foreground">
              {WORD_CLASS_LABELS[wordClass]}
            </p>
          </div>
        </div>
        <Link
          to="/ngu-phap/cach-chia"
          onClick={onClose}
          data-ocid="dictionary.conjugation.rules_link"
          className="inline-flex min-h-11 items-center gap-1.5 rounded-md px-3 text-sm font-medium text-primary underline underline-offset-4 hover:bg-secondary"
        >
          Bảng quy tắc chia thể
          <ExternalLink className="size-3.5" aria-hidden="true" />
        </Link>
      </div>

      <div className="max-h-80 overflow-y-auto rounded-lg border">
        <table className="w-full text-left text-sm">
          <thead className="sticky top-0 bg-muted/80 text-xs text-muted-foreground desktop-blur-safe">
            <tr>
              <th className="px-3 py-2 font-medium">Thể chia</th>
              <th className="px-3 py-2 font-medium">Dạng tiếng Nhật</th>
              <th className="w-12 px-2 py-2 text-right font-medium">Nghe</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((item) => (
              <tr
                key={item.key}
                className="hover:bg-muted/40"
                data-rule-id={item.conjugationRuleId}
              >
                <td className="px-3 py-2">
                  <span className="block font-medium text-foreground">
                    {item.labelVi}
                  </span>
                  <span
                    lang="ja"
                    className="block font-jp-sans text-xs text-muted-foreground"
                  >
                    {item.labelJa}
                  </span>
                </td>
                <td className="px-3 py-2">
                  <span
                    lang="ja"
                    className="block font-jp-sans text-base font-medium text-foreground"
                  >
                    {item.form}
                  </span>
                  {item.reading && item.reading !== item.form && (
                    <span
                      lang="ja"
                      className="block font-jp-sans text-xs text-muted-foreground"
                    >
                      {item.reading}
                    </span>
                  )}
                </td>
                <td className="px-2 py-1 text-right">
                  <SpeakButton
                    textJa={item.reading || item.form}
                    label={item.form}
                    ocid={`dictionary.conjugation.speak.${item.key}`}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
