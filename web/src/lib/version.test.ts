import { describe, expect, it } from "vitest";
import { describeVersion } from "./version";

describe("describeVersion", () => {
  it("shows the release and the build", () => {
    expect(describeVersion("1.2.3+42")).toBe("Chordlark 1.2.3 · build 42");
    expect(describeVersion("0.6.0-rc.1+7")).toBe("Chordlark 0.6.0-rc.1 · build 7");
    expect(describeVersion("0.6.0")).toBe("Chordlark 0.6.0");
  });
  it("says when it isn't a release", () => {
    expect(describeVersion("dev")).toBe("Chordlark · development version");
  });
  it("shows nothing without a version", () => {
    expect(describeVersion(undefined)).toBeNull();
    expect(describeVersion("")).toBeNull();
  });
});
