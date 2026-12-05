import type { CompoundEntry } from "@/core/content/types";
import type { RadicalNode } from "@/core/kanji/kanjivgTypes";

export interface KanjiRadicalTreeProps {
  radicals: readonly RadicalNode[];
  compounds: readonly CompoundEntry[];
  onyomi: readonly string[];
  kunyomi: readonly string[];
}

function katakanaToHiragana(input: string): string {
  return input.replace(/[\u30a1-\u30f6]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0x60),
  );
}

function normalizeReadingStem(raw: string): string {
  const cleaned = raw.replace(/[.\-\s()（）]/g, "");
  return katakanaToHiragana(cleaned.split(".")[0] ?? cleaned).trim();
}

function classifyCompounds(
  compounds: readonly CompoundEntry[],
  onyomi: readonly string[],
  kunyomi: readonly string[],
): {
  onGroup: CompoundEntry[];
  kunGroup: CompoundEntry[];
  otherGroup: CompoundEntry[];
} {
  const onStems = onyomi.map(normalizeReadingStem).filter(Boolean);
  const kunStems = kunyomi
    .map((k) => katakanaToHiragana(k.split(".")[0] ?? k).replace(/[-\s]/g, ""))
    .filter(Boolean);

  const onGroup: CompoundEntry[] = [];
  const kunGroup: CompoundEntry[] = [];
  const otherGroup: CompoundEntry[] = [];

  for (const compound of compounds) {
    const reading = katakanaToHiragana(compound.reading);
    if (onStems.some((stem) => reading.includes(stem))) {
      onGroup.push(compound);
    } else if (kunStems.some((stem) => reading.includes(stem))) {
      kunGroup.push(compound);
    } else {
      otherGroup.push(compound);
    }
  }
  return { onGroup, kunGroup, otherGroup };
}

function RadicalBranch({
  node,
  depth = 0,
}: {
  node: RadicalNode;
  depth?: number;
}) {
  return (
    <li className={depth > 0 ? "ml-4 border-l border-border/60 pl-3" : ""}>
      <div className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2 py-1 text-xs">
        <span
          lang="ja"
          className="font-jp text-base font-semibold text-foreground"
        >
          {node.element}
        </span>
        {node.radical ? (
          <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
            Bộ chính
          </span>
        ) : null}
        {node.position ? (
          <span className="text-[11px] text-muted-foreground">
            {node.position}
          </span>
        ) : null}
      </div>
      {node.children.length > 0 ? (
        <ul className="mt-1.5 space-y-1.5">
          {node.children.map((child, index) => (
            <RadicalBranch
              key={`${node.element}-${child.element}-${index}`}
              node={child}
              depth={depth + 1}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function KanjiRadicalTree({
  radicals,
  compounds,
  onyomi,
  kunyomi,
}: KanjiRadicalTreeProps) {
  const { onGroup, kunGroup, otherGroup } = classifyCompounds(
    compounds,
    onyomi,
    kunyomi,
  );

  return (
    <div className="space-y-4">
      <div>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Cấu tạo bộ thủ
        </h3>
        {radicals.length > 0 ? (
          <ul className="space-y-2">
            {radicals.map((node, index) => (
              <RadicalBranch key={`${node.element}-${index}`} node={node} />
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">
            Chưa có cây bộ thủ cho chữ này.
          </p>
        )}
      </div>

      {compounds.length > 0 ? (
        <div className="space-y-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Từ ghép theo cách đọc ({compounds.length})
          </h3>
          {[
            { label: "Âm On", items: onGroup },
            { label: "Âm Kun", items: kunGroup },
            { label: "Khác", items: otherGroup },
          ]
            .filter((group) => group.items.length > 0)
            .map((group) => (
              <div key={group.label} className="space-y-1">
                <p className="text-[11px] font-medium text-muted-foreground">
                  {group.label}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {group.items.map((item) => (
                    <span
                      key={item.id}
                      className="inline-flex items-baseline gap-1.5 rounded-md border border-border/60 bg-card px-2 py-1 text-xs"
                    >
                      <span
                        lang="ja"
                        className="font-jp font-semibold text-foreground"
                      >
                        {item.word}
                      </span>
                      <span
                        lang="ja"
                        className="font-jp text-[11px] text-muted-foreground"
                      >
                        {item.reading}
                      </span>
                      <span className="text-[11px] text-foreground/80">
                        · {item.meaning}
                      </span>
                    </span>
                  ))}
                </div>
              </div>
            ))}
        </div>
      ) : null}
    </div>
  );
}
