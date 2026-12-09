import { useExtensionPackVersion } from "@/adapters/extensions/packEvents";
import { loadRadicalsPack } from "@/adapters/extensions/radicalsSource";
import { Button } from "@/components/ui/button";
import type {
  LookupComponentEntry,
  RadicalsEdrdgPack,
} from "@/core/kanji/radicalsTypes";
import { Link } from "@tanstack/react-router";
import { Download, Info, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

export interface RadicalLookupPanelProps {
  selectedSymbols: readonly string[];
  onToggleSymbol: (symbol: string) => void;
  onClearSelection: () => void;
  onPackLoaded?: (pack: RadicalsEdrdgPack | null) => void;
  initialPack?: RadicalsEdrdgPack | null;
}

export interface StrokeComponentGroup {
  strokes: number;
  items: LookupComponentEntry[];
}

export function groupComponentsByStrokes(
  components: readonly LookupComponentEntry[],
): StrokeComponentGroup[] {
  const byStrokes = new Map<number, LookupComponentEntry[]>();
  for (const entry of components) {
    const bucket = byStrokes.get(entry.strokes);
    if (bucket) bucket.push(entry);
    else byStrokes.set(entry.strokes, [entry]);
  }
  return Array.from(byStrokes.entries())
    .sort(([a], [b]) => a - b)
    .map(([strokes, items]) => ({ strokes, items }));
}

export function toggleComponentSymbol(
  selected: readonly string[],
  symbol: string,
): string[] {
  if (selected.includes(symbol)) {
    return selected.filter((item) => item !== symbol);
  }
  return [...selected, symbol];
}

export function RadicalLookupPanel({
  selectedSymbols,
  onToggleSymbol,
  onClearSelection,
  onPackLoaded,
  initialPack,
}: RadicalLookupPanelProps) {
  const packVersion = useExtensionPackVersion();
  const [pack, setPack] = useState<RadicalsEdrdgPack | null>(
    initialPack ?? null,
  );
  const [loading, setLoading] = useState<boolean>(initialPack === undefined);

  useEffect(() => {
    void packVersion;
    if (initialPack !== undefined) {
      setPack(initialPack);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);

    loadRadicalsPack()
      .then((loaded) => {
        if (cancelled) return;
        setPack(loaded);
        setLoading(false);
        onPackLoaded?.(loaded);
      })
      .catch(() => {
        if (cancelled) return;
        setPack(null);
        setLoading(false);
        onPackLoaded?.(null);
      });

    return () => {
      cancelled = true;
    };
  }, [initialPack, onPackLoaded, packVersion]);

  const selectedSet = useMemo(
    () => new Set(selectedSymbols),
    [selectedSymbols],
  );

  const strokeGroups = useMemo(
    () => (pack ? groupComponentsByStrokes(pack.components) : []),
    [pack],
  );

  const katakanaNotes = useMemo(
    () =>
      pack
        ? pack.components.filter(
            (entry) => entry.isKatakanaSubstitute && Boolean(entry.noteVi),
          )
        : [],
    [pack],
  );

  return (
    <section
      aria-labelledby="radical-lookup-heading"
      data-ocid="radical_lookup.panel"
      className="space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2
            id="radical-lookup-heading"
            className="text-base font-semibold text-foreground"
          >
            Thành phần tra cứu
          </h2>
          {pack ? (
            <p className="text-xs text-muted-foreground">
              Chọn một hoặc nhiều thành phần theo số nét để thu hẹp danh sách
              Kanji.
            </p>
          ) : null}
        </div>

        {pack && selectedSymbols.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              Đã chọn {selectedSymbols.length} thành phần
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onClearSelection}
              className="min-h-11 gap-1.5 rounded-lg"
              data-ocid="radical_lookup.clear_button"
            >
              <X className="h-4 w-4" aria-hidden="true" />
              Xóa chọn
            </Button>
          </div>
        ) : null}
      </div>

      {loading ? (
        <p className="py-4 text-center text-sm text-muted-foreground">
          Đang tải thành phần tra cứu…
        </p>
      ) : !pack ? (
        <div
          className="rounded-lg border border-dashed border-border bg-muted/40 p-4 text-sm"
          data-ocid="radical_lookup.missing_pack"
        >
          <p className="text-muted-foreground">
            Chưa cài gói mở rộng{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs text-foreground">
              radicals-edrdg
            </code>{" "}
            (tùy chọn). Bạn vẫn có thể tra cứu Kanji bằng ô tìm kiếm, bài học và
            vẽ tay bình thường.
          </p>
          <Button
            asChild
            variant="outline"
            size="sm"
            className="mt-3 min-h-11 gap-1.5 rounded-lg"
          >
            <Link to="/tai-khoan" data-ocid="radical_lookup.install_link">
              <Download className="h-4 w-4" aria-hidden="true" />
              Mở Tài khoản để tải gói thành phần tra cứu
            </Link>
          </Button>
        </div>
      ) : (
        <>
          <div
            className="max-h-72 space-y-3 overflow-y-auto pr-1"
            data-ocid="radical_lookup.groups"
          >
            {strokeGroups.map((group) => (
              <div key={group.strokes} className="space-y-1.5">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {group.strokes} nét
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {group.items.map((entry) => {
                    const active = selectedSet.has(entry.symbol);
                    return (
                      <button
                        key={entry.symbol}
                        type="button"
                        lang="ja"
                        aria-pressed={active}
                        aria-label={
                          entry.isKatakanaSubstitute && entry.noteVi
                            ? `${entry.symbol} — ${entry.noteVi}`
                            : entry.symbol
                        }
                        title={entry.noteVi}
                        onClick={() => onToggleSymbol(entry.symbol)}
                        data-ocid={`radical_lookup.component.${entry.symbol}`}
                        className={`font-jp relative inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border px-2 text-lg font-medium transition-smooth focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          active
                            ? "border-primary bg-primary text-primary-foreground shadow-subtle"
                            : "border-border bg-card text-foreground hover:border-primary/40 hover:bg-muted"
                        }`}
                      >
                        <span>{entry.symbol}</span>
                        {entry.isKatakanaSubstitute ? (
                          <span
                            aria-hidden="true"
                            className={`absolute right-1 top-1 h-1.5 w-1.5 rounded-full ${
                              active ? "bg-primary-foreground" : "bg-primary"
                            }`}
                          />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          {katakanaNotes.length > 0 ? (
            <div
              className="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground"
              data-ocid="radical_lookup.katakana_notes"
            >
              <div className="mb-1.5 flex items-center gap-1.5 font-medium text-foreground">
                <Info
                  className="h-3.5 w-3.5 shrink-0 text-primary"
                  aria-hidden="true"
                />
                <span>Chú thích ký hiệu Katakana thay thế</span>
              </div>
              <ul className="space-y-1">
                {katakanaNotes.map((entry) => {
                  const highlighted = selectedSet.has(entry.symbol);
                  return (
                    <li
                      key={entry.symbol}
                      className={
                        highlighted ? "font-medium text-foreground" : undefined
                      }
                    >
                      <span
                        lang="ja"
                        className="font-jp mr-1.5 inline-block rounded bg-card px-1.5 py-0.5 text-foreground"
                      >
                        {entry.symbol}
                      </span>
                      <span>{entry.noteVi}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
