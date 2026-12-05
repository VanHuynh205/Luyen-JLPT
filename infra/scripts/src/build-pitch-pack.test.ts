import { describe, expect, it } from "vitest";
import { parseKanjiumTsv } from "./build-pitch-pack";

describe("parseKanjiumTsv", () => {
  it("parses Kanjium tab rows into downstep arrays filtered to pack vocabulary", () => {
    const tsv = "食べる\tたべる\t2\n橋\tはし\t2,0\n無関係\tむかんけい\t1\n";
    const result = parseKanjiumTsv(tsv, new Set(["食べる|たべる", "橋|はし"]));
    expect(result).toEqual({ "食べる|たべる": [2], "橋|はし": [2, 0] });
  });

  it("ignores malformed or non-numeric pitch entries safely", () => {
    const tsv =
      "# comment\n食べる\tたべる\t2, (nakadaka), -1, 0\n\n空\tそら\tabc\n";
    const result = parseKanjiumTsv(tsv, new Set(["食べる|たべる", "空|そら"]));
    expect(result).toEqual({ "食べる|たべる": [2, 0] });
  });
});
