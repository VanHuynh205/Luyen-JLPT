import { describe, expect, it } from "vitest";
import { type ChoukaiN3Exam, validateChoukaiN3Exam } from "./choukai-n3-schema";

function makeValidExam(): ChoukaiN3Exam {
  return {
    id: "n3-choukai-sim-01",
    level: "n3",
    title: "Đề luyện nghe mô phỏng JLPT N3 số 1",
    label: "Bài luyện mô phỏng N3",
    audioPath: "audio/n3/sim-01/full.opus",
    mondai: [
      {
        mondai: 1,
        titleJa: "課題理解",
        titleVi: "Hiểu nhiệm vụ",
        questions: [
          {
            id: "n3-sim-01-m1-q1",
            number: 1,
            prompt: "女の人はこれからまず何をしますか。",
            choices: [
              "資料をコピーする",
              "会議室を予約する",
              "メールを送る",
              "部長に電話する",
            ],
            answerIndex: 0,
            audioPath: "audio/n3/sim-01/m1-q1.opus",
          },
        ],
      },
      {
        mondai: 2,
        titleJa: "ポイント理解",
        titleVi: "Hiểu điểm chính",
        questions: [
          {
            id: "n3-sim-01-m2-q1",
            number: 1,
            prompt: "男の人はどうして遅れましたか。",
            choices: [
              "電車が止まったから",
              "寝坊したから",
              "道に迷ったから",
              "忘れ物を取りに戻ったから",
            ],
            answerIndex: 1,
          },
        ],
      },
      {
        mondai: 3,
        titleJa: "概要理解",
        titleVi: "Hiểu khái quát",
        questions: [
          {
            id: "n3-sim-01-m3-q1",
            number: 1,
            prompt: "女の人は何について話していますか。",
            choices: [
              "新しい図書館の使い方",
              "町の祭りの予定",
              "ゴミの出し方の変更",
              "バスの時刻表",
            ],
            answerIndex: 2,
          },
        ],
      },
      {
        mondai: 4,
        titleJa: "発話表現",
        titleVi: "Biểu đạt lời nói",
        questions: [
          {
            id: "n3-sim-01-m4-q1",
            number: 1,
            prompt: "矢印の人は何と言いますか。",
            choices: ["1番", "2番", "3番"],
            answerIndex: 0,
            illustrationPath: "images/n3/sim-01/m4-q1.png",
            altVi: "Người đàn ông đang nhờ đồng nghiệp giữ cửa thang máy.",
          },
        ],
      },
      {
        mondai: 5,
        titleJa: "即時応答",
        titleVi: "Phản xạ nhanh",
        questions: [
          {
            id: "n3-sim-01-m5-q1",
            number: 1,
            prompt: "あ、その荷物、重そうですね。持ちましょうか。",
            choices: [
              "すみません、お願いします。",
              "いいえ、重くなかったです。",
              "ええ、そこに置いてください。",
            ],
            answerIndex: 0,
          },
        ],
      },
    ],
  };
}

describe("validateChoukaiN3Exam", () => {
  it("accepts a valid 5-Mondai N3 Choukai simulated exam", () => {
    const result = validateChoukaiN3Exam(makeValidExam());
    expect(result).toEqual({ ok: true, errors: [] });
  });

  it("accepts required disclaimer in disclaimer field when label differs", () => {
    const exam = makeValidExam();
    exam.label = "Đề luyện tập số 1";
    exam.disclaimer = "Lưu ý: Bài luyện mô phỏng N3 tự biên soạn.";
    expect(validateChoukaiN3Exam(exam).ok).toBe(true);
  });

  it("rejects missing exact 'Bài luyện mô phỏng N3' label/disclaimer", () => {
    const exam = makeValidExam();
    exam.label = "Đề thi thử JLPT N3";
    const result = validateChoukaiN3Exam(exam);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes("Bài luyện mô phỏng N3"))).toBe(
      true,
    );
  });

  it("rejects when any of the 5 Mondai is missing or duplicated", () => {
    const missing = makeValidExam();
    missing.mondai = missing.mondai.filter((m) => m.mondai !== 3);
    const missingRes = validateChoukaiN3Exam(missing);
    expect(missingRes.ok).toBe(false);
    expect(missingRes.errors.some((e) => e.includes("Mondai 3"))).toBe(true);

    const dup = makeValidExam();
    dup.mondai[4] = { ...dup.mondai[0] };
    const dupRes = validateChoukaiN3Exam(dup);
    expect(dupRes.ok).toBe(false);
  });

  it("requires illustrationPath and non-empty altVi on Mondai 4", () => {
    const noImg = makeValidExam();
    noImg.mondai[3].questions[0].illustrationPath = undefined;
    const noImgRes = validateChoukaiN3Exam(noImg);
    expect(noImgRes.ok).toBe(false);
    expect(noImgRes.errors.some((e) => e.includes("illustrationPath"))).toBe(
      true,
    );

    const blankAlt = makeValidExam();
    blankAlt.mondai[3].questions[0].altVi = "   ";
    const blankAltRes = validateChoukaiN3Exam(blankAlt);
    expect(blankAltRes.ok).toBe(false);
    expect(blankAltRes.errors.some((e) => e.includes("altVi"))).toBe(true);
  });

  it("requires exactly 3 choices and valid 0..2 answerIndex on Mondai 5", () => {
    const fourChoices = makeValidExam();
    fourChoices.mondai[4].questions[0].choices.push("Lựa chọn thừa");
    const fourRes = validateChoukaiN3Exam(fourChoices);
    expect(fourRes.ok).toBe(false);
    expect(fourRes.errors.some((e) => e.includes("3"))).toBe(true);

    const badIndex = makeValidExam();
    badIndex.mondai[4].questions[0].answerIndex = 3;
    const idxRes = validateChoukaiN3Exam(badIndex);
    expect(idxRes.ok).toBe(false);
    expect(idxRes.errors.some((e) => e.includes("answerIndex"))).toBe(true);
  });

  it("hard-rejects jlpt.jp audio/media URLs including subdomains, case variants, and protocol-relative", () => {
    const urls = [
      "https://www.jlpt.jp/samples/mp3/N3Sample.mp3",
      "http://JLPT.JP/samples/n3.mp3",
      "//cdn.sub.JlPt.Jp/audio/n3.opus",
      "https://jlpt.jp/n3/q1.mp3",
    ];
    for (const url of urls) {
      const exam = makeValidExam();
      exam.mondai[0].questions[0].audioUrl = url;
      const result = validateChoukaiN3Exam(exam);
      expect(result.ok, `expected rejection for ${url}`).toBe(false);
      expect(result.errors.some((e) => e.includes("jlpt.jp"))).toBe(true);
    }

    const mediaExam = makeValidExam();
    mediaExam.mediaUrl = "//www.jlpt.jp/media/n3.mp3";
    expect(validateChoukaiN3Exam(mediaExam).ok).toBe(false);
  });

  it("hard-rejects jlpt.jp audio URLs with trailing DNS root dots at exam and question levels", () => {
    const fqdnUrls = [
      "https://jlpt.jp./audio.mp3",
      "https://www.jlpt.jp./q1.mp3",
    ];
    for (const url of fqdnUrls) {
      const examLevel = makeValidExam();
      examLevel.audioUrl = url;
      const examRes = validateChoukaiN3Exam(examLevel);
      expect(examRes.ok, `expected exam-level rejection for ${url}`).toBe(
        false,
      );
      expect(examRes.errors.some((e) => e.includes("jlpt.jp"))).toBe(true);

      const questionLevel = makeValidExam();
      questionLevel.mondai[0].questions[0].audioUrl = url;
      const qRes = validateChoukaiN3Exam(questionLevel);
      expect(qRes.ok, `expected question-level rejection for ${url}`).toBe(
        false,
      );
      expect(qRes.errors.some((e) => e.includes("jlpt.jp"))).toBe(true);
    }

    const benignPathExam = makeValidExam();
    benignPathExam.audioUrl =
      "https://media.example.org/archive/jlpt.jp./q.mp3";
    expect(validateChoukaiN3Exam(benignPathExam)).toEqual({
      ok: true,
      errors: [],
    });
  });

  it("rejects prototype-polluting keys (__proto__, constructor, prototype)", () => {
    const withProto: unknown = JSON.parse(
      `{"__proto__":{"polluted":true},"id":"x","level":"n3","title":"t","label":"Bài luyện mô phỏng N3","mondai":[]}`,
    );
    const protoRes = validateChoukaiN3Exam(withProto);
    expect(protoRes.ok).toBe(false);
    expect(protoRes.errors.some((e) => e.includes("__proto__"))).toBe(true);

    const withCtor: Record<string, unknown> = {
      ...makeValidExam(),
      constructor: { bad: true },
    };
    const ctorRes = validateChoukaiN3Exam(withCtor);
    expect(ctorRes.ok).toBe(false);
    expect(ctorRes.errors.some((e) => e.includes("constructor"))).toBe(true);

    const withPrototype = makeValidExam() as unknown as Record<string, unknown>;
    (withPrototype.mondai as Record<string, unknown>[])[0].prototype = {};
    const prototypeRes = validateChoukaiN3Exam(withPrototype);
    expect(prototypeRes.ok).toBe(false);
    expect(prototypeRes.errors.some((e) => e.includes("prototype"))).toBe(true);
  });

  it("rejects null bytes and HTML tags in strings", () => {
    const nullExam = makeValidExam();
    nullExam.title = "Đề thi\0ẩn";
    const nullRes = validateChoukaiN3Exam(nullExam);
    expect(nullRes.ok).toBe(false);
    expect(nullRes.errors.some((e) => e.includes("null"))).toBe(true);

    const htmlExam = makeValidExam();
    htmlExam.mondai[0].questions[0].prompt = "<script>alert(1)</script>質問";
    const htmlRes = validateChoukaiN3Exam(htmlExam);
    expect(htmlRes.ok).toBe(false);
    expect(htmlRes.errors.some((e) => e.includes("HTML"))).toBe(true);
  });

  it("rejects unsafe illustrationPath values (traversal, absolute URLs, leading slash)", () => {
    const badPaths = [
      "../secret.png",
      "images/../../etc/passwd",
      "/images/m4-q1.png",
      "https://example.com/m4-q1.png",
      "//example.com/m4-q1.png",
      "images\\m4-q1.png",
      "javascript:alert(1)",
    ];
    for (const badPath of badPaths) {
      const exam = makeValidExam();
      exam.mondai[3].questions[0].illustrationPath = badPath;
      const result = validateChoukaiN3Exam(exam);
      expect(result.ok, `expected rejection for ${badPath}`).toBe(false);
      expect(result.errors.some((e) => e.includes("illustrationPath"))).toBe(
        true,
      );
    }
  });
});
