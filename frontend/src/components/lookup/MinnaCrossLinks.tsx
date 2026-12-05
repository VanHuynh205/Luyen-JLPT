import type { CrossLinkTarget } from "@/core/content/knowledgeGraph";
import { cn } from "@/lib/utils";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";

const HAS_JA_RE = /[\u3040-\u30ff\u4e00-\u9faf]/;

export interface MinnaCrossLinksProps {
  links: readonly CrossLinkTarget[];
  maxItems?: number;
  className?: string;
  onNavigate?: () => void;
}

export function MinnaCrossLinks({
  links,
  maxItems = 6,
  className,
  onNavigate,
}: MinnaCrossLinksProps) {
  const visible = links.slice(0, maxItems);
  if (visible.length === 0) return null;

  return (
    <div
      data-ocid="lookup.minna_cross_links"
      className={cn("flex flex-wrap gap-2", className)}
    >
      {visible.map((link) => {
        const isJa = HAS_JA_RE.test(link.label);
        return (
          <Link
            key={`${link.kind}:${link.to}:${link.label}`}
            to={link.to}
            params={link.params}
            onClick={onNavigate}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border bg-secondary/60 px-3 py-1.5 text-xs font-medium text-secondary-foreground transition-smooth hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="text-muted-foreground">{link.badge}:</span>
            <span
              lang={isJa ? "ja" : undefined}
              className={isJa ? "font-jp-sans" : undefined}
            >
              {link.label}
            </span>
            <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
          </Link>
        );
      })}
    </div>
  );
}
