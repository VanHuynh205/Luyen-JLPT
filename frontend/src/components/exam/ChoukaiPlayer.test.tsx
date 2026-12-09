import type { AudioPlaybackState, AudioSourceSpec } from "@/core/audio/types";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ChoukaiPlayer,
  SHADOWING_RATES,
  advanceShadowingLoop,
} from "./ChoukaiPlayer";

const mockPlay = vi.fn<
  (source: AudioSourceSpec, options?: unknown) => Promise<void>
>(async () => {});
let mockAudioState: AudioPlaybackState = {
  status: "idle",
  currentTime: 0,
  duration: 0,
  playbackRate: 1,
  tier: null,
};

vi.mock("@/hooks/useAudio", () => ({
  useAudio: () => ({
    state: mockAudioState,
    play: mockPlay,
    pause: vi.fn(),
    resume: vi.fn(),
    seek: vi.fn(),
    setRate: vi.fn(),
    setLoop: vi.fn(),
    stop: vi.fn(),
  }),
}));

const capturedButtons = new Map<string, () => void>();

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onClick,
    "data-ocid": ocid,
    ...rest
  }: {
    children?: ReactNode;
    onClick?: () => void;
    "data-ocid"?: string;
    [key: string]: unknown;
  }) => {
    if (ocid && onClick) {
      capturedButtons.set(ocid, onClick);
    }
    return (
      <button type="button" data-ocid={ocid} {...rest}>
        {children}
      </button>
    );
  },
}));

beforeEach(() => {
  mockPlay.mockClear();
  capturedButtons.clear();
  mockAudioState = {
    status: "idle",
    currentTime: 0,
    duration: 0,
    playbackRate: 1,
    tier: null,
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
});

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

  it("displays missing local pack status in Vietnamese when errorCode is missing-local-pack", () => {
    mockAudioState = {
      status: "error",
      currentTime: 0,
      duration: 0,
      playbackRate: 1,
      tier: null,
      errorCode: "missing-local-pack",
    };

    const html = renderToStaticMarkup(
      <ChoukaiPlayer
        mode="exam"
        examCode="2024-07"
        trackKey="n4-2024-07/full.opus"
      />,
    );

    expect(html).toContain(
      "Chưa cài gói audio cục bộ. Hãy vào Tài khoản → Gói mở rộng để nạp tệp .tar cá nhân trên máy, hoặc xem script nghe bên dưới.",
    );
  });

  it("never passes remoteObjectPath to play() for audio-n4-exams in either public-open or personal-study builds", () => {
    for (const profile of ["public-open", "personal-study"] as const) {
      mockPlay.mockClear();
      capturedButtons.clear();
      vi.stubEnv("VITE_PACK_PROFILE", profile);

      renderToStaticMarkup(
        <ChoukaiPlayer
          mode="review"
          examCode="2024-07"
          trackKey="n4-2024-07/full.opus"
          remoteObjectPath="n4/audio-n4-exams-1.0.0.tar"
        />,
      );

      const playClick = capturedButtons.get("choukai.play_button");
      expect(playClick).toBeDefined();
      playClick?.();

      expect(mockPlay).toHaveBeenCalledTimes(1);
      const source = mockPlay.mock.calls[0]?.[0];
      expect(source).toMatchObject({
        packId: "audio-n4-exams",
        entryKey: "n4-2024-07/full.opus",
      });
      expect(source?.remoteObjectPath).toBeUndefined();
      expect("remoteObjectPath" in (source ?? {})).toBe(false);
    }
  });
});
