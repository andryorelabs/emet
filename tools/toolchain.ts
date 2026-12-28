/**
 * The toolchain pin table (spec S1). Every value here is the exact pin the repo must carry;
 * `tools/toolchain-drift.test.ts` fails when a manifest, `.node-version` or a workflow
 * drifts from it. Renovate moves the pins, and this table moves with them in the same PR.
 */
export const TOOLCHAIN: Readonly<Record<string, string>> = {
  oxlint: "1.99.0",
  "@oxlint/plugins": "1.99.0",
  oxfmt: "0.84.0",
  "oxlint-tsgolint": "7.1.2000",
  typescript7: "npm:typescript@7.1.2",
  typescript: "npm:@typescript/typescript6@6.0.2",
  bun: "1.5.0",
  "@types/bun": "1.5.0",
  node: "26.15.1",
  actionlint: "1.7.12",
  zizmor: "1.33.1",
  "lycheeverse/lychee-action": "e7477775783ea5526144ba13e8db5eec57747ce8",
};
