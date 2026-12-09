import { Badge } from "@/components/ui/badge";
import type { UnifiedSearchHit } from "@/core/dictionary/search";
import type { DictExample } from "@/core/dictionary/types";
import { parseSafeWiktionaryArticleUrl } from "@/core/dictionary/validate";

const MAX_TALPCO_EXAMPLES = 2;

export function parseSafeWiktionaryUrl(url: string): string | null {
  return parseSafeWiktionaryArticleUrl(url);
}

export interface DictSourceBadgesProps {
  hit: Pick<
    UnifiedSearchHit,
    "source" | "meaningLang" | "sensesVi" | "sensesEn" | "examples"
  >;
  disableExternalLinks?: boolean;
}

export function DictSourceBadges({
  hit,
  disableExternalLinks = false,
}: DictSourceBadgesProps) {
  const hasMetadata =
    hit.source === "dict-ext" ||
    Boolean(hit.sensesVi?.length) ||
    Boolean(hit.sensesEn?.length) ||
    Boolean(hit.examples?.length);

  if (!hasMetadata) return null;

  const isEnglishFallback = hit.meaningLang === "en";
  const wiktionaryAttributions: Array<{
    key: string;
    safeUrl: string | null;
    revision?: string;
    modified?: boolean;
  }> = [];
  const seenWikt = new Set<string>();
  for (const sense of hit.sensesVi ?? []) {
    if (sense.source !== "wiktionary-vi") continue;
    const rawUrl = sense.attribution?.url ?? "";
    const revision = sense.attribution?.revision ?? "";
    const modified = sense.attribution?.modified;
    const dedupeKey = `${rawUrl}|${revision}|${String(modified)}`;
    if (seenWikt.has(dedupeKey)) continue;
    seenWikt.add(dedupeKey);
    wiktionaryAttributions.push({
      key: dedupeKey,
      safeUrl: rawUrl ? parseSafeWiktionaryUrl(rawUrl) : null,
      revision: revision || undefined,
      modified,
    });
  }
  const hasTufs = Boolean(hit.sensesVi?.some((s) => s.source === "tufs-vi"));
  const talpcoExamples = (hit.examples ?? [])
    .filter((ex): ex is DictExample => ex.source === "talpco")
    .slice(0, MAX_TALPCO_EXAMPLES);

  if (
    !isEnglishFallback &&
    wiktionaryAttributions.length === 0 &&
    !hasTufs &&
    talpcoExamples.length === 0
  ) {
    return null;
  }

  return (
    <div
      data-ocid="dictionary.source_badges"
      className="space-y-1.5 text-xs text-muted-foreground"
    >
      <div className="flex flex-wrap items-center gap-2">
        {isEnglishFallback && (
          <>
            <Badge
              variant="outline"
              className="text-xs font-medium"
              title="EDRDG JMdict · CC-BY-SA-4.0"
            >
              Tiếng Anh · JMdict
            </Badge>
            <span>CC-BY-SA-4.0</span>
          </>
        )}

        {hasTufs && (
          <Badge variant="outline" className="text-xs font-medium">
            TUFS · CC-BY-4.0
          </Badge>
        )}

        {wiktionaryAttributions.map((attr) => (
          <span
            key={attr.key}
            className="inline-flex flex-wrap items-center gap-1.5"
          >
            {attr.safeUrl && !disableExternalLinks ? (
              <a
                href={attr.safeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center text-primary underline underline-offset-4"
              >
                Nguồn Wiktionary
              </a>
            ) : (
              <span className="font-medium text-foreground">
                Nguồn Wiktionary
              </span>
            )}
            {attr.revision && <span>(phiên bản {attr.revision})</span>}
            {attr.modified !== undefined && (
              <span>{attr.modified ? "Đã chỉnh sửa" : "Nguyên bản"}</span>
            )}
            <span>CC-BY-SA-4.0 ShareAlike</span>
          </span>
        ))}
      </div>

      {talpcoExamples.length > 0 && (
        <div className="space-y-1 rounded-md border border-border/60 bg-muted/40 p-2">
          <div className="font-medium text-muted-foreground">
            Ví dụ · TALPCo · CC-BY-4.0
          </div>
          <ul className="space-y-1">
            {talpcoExamples.map((ex, idx) => (
              <li
                key={ex.sentenceId ?? `${ex.ja}-${idx}`}
                className="space-y-0.5"
              >
                <p lang="ja" className="font-jp-sans text-foreground">
                  {ex.ja}
                </p>
                <p className="text-muted-foreground">{ex.vi}</p>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
