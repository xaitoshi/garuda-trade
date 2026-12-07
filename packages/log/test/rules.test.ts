import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const eslint = new ESLint({ cwd: root });

async function messages(code: string, rel: string) {
  const [result] = await eslint.lintText(code, { filePath: path.join(root, rel) });
  return (result?.messages ?? []).map((m) => `${m.ruleId ?? ""} ${m.message}`);
}

describe("lint rules name the fix", () => {
  it("rejects console and as-unknown-as in production source", async () => {
    const found = await messages(
      `export const cast = (fetch as unknown as { now(): number });\nconsole.log("leak");\n`,
      "packages/api/src/violation.ts",
    );
    expect(found.some((m) => m.includes("@garuda/log"))).toBe(true);
    expect(found.some((m) => m.includes("as unknown as"))).toBe(true);
  });

  it("allows console and double casts in tests", async () => {
    const found = await messages(
      `export const cast = (fetch as unknown as { now(): number });\nconsole.log("ok");\n`,
      "packages/api/test/violation.test.ts",
    );
    expect(found.filter((m) => m.includes("no-restricted-syntax"))).toEqual([]);
  });

  it("allows a double cast in the Phoenix adapter and still rejects console", async () => {
    const found = await messages(
      `export const cast = (fetch as unknown as { now(): number });\nconsole.log("leak");\n`,
      "packages/market-data/src/phoenix.ts",
    );
    expect(found.some((m) => m.includes("as unknown as"))).toBe(false);
    expect(found.some((m) => m.includes("@garuda/log"))).toBe(true);
  });

  it("rejects a hook that omits a dependency", async () => {
    const found = await messages(
      `import { useEffect } from "react";\nexport function Bad(p: { n: number }) {\n  useEffect(() => { void p.n; }, []);\n}\n`,
      "packages/web/src/Bad.tsx",
    );
    expect(found.some((m) => m.includes("react-hooks/exhaustive-deps"))).toBe(true);
  });
});
