import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ChoukaiPlayer,
  SHADOWING_RATES,
  advanceShadowingLoop,
} from "./ChoukaiPlayer";

describe("ChoukaiPlayer", () => {
  it("locks replay and hides A-B / speed / recording controls in exam mode", () => {
    const html = renderToStaticMarkup(
      <ChoukaiPlayer
        mode="exam"
        examCode="2024-07"
        trackKey="n4-2024-07/full.opus"
      />,
    );
    expect(html).toContain('data-ocid="choukai.player"');
    expect(html).toContain("Phát băng nghe (1 lần chuẩn JLPT)");
    expect(html).not.toContain('data-ocid="shadowing.speed.group"');
    expect(html).not.toContain('data-ocid="shadowing.loop_ab.button"');
    expect(html).not.toContain("0.75×");
    expect(html).not.toContain("Đặt điểm A");
    expect(html).not.toContain("Thu giọng so sánh");
  });

  it("exposes 0.75x-1.25x speed buttons, A-B loop toggle, cues and local recorder in review mode", () => {
    const html = renderToStaticMarkup(
      <ChoukaiPlayer
        mode="review"
        examCode="2024-07"
        trackKey="n4-2024-07/full.opus"
        cues={[{ startSec: 4, endSec: 9.5, speaker: "男" }]}
      />,
    );
    expect(html).toContain('data-ocid="shadowing.speed.group"');
    expect(html).toContain('data-ocid="shadowing.loop_ab.button"');
    for (const rate of SHADOWING_RATES) {
      expect(html).toContain(`${rate}×`);
    }
    expect(html).toContain("Đặt điểm A");
    expect(html).toContain("Thu giọng so sánh");
    expect(html).toContain("男");
  });

  it("advances A-B shadowing loop cleanly: unset -> A -> A..B enabled -> cleared", () => {
    const step1 = advanceShadowingLoop(null, 4.2);
    expect(step1).toEqual({ startSec: 4.2, endSec: 4.2, enabled: false });

    const step2 = advanceShadowingLoop(step1, 11.5);
    expect(step2).toEqual({ startSec: 4.2, endSec: 11.5, enabled: true });

    const step3 = advanceShadowingLoop(step2, 8);
    expect(step3).toBeNull();
  });
});
