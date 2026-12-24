import type { CoverageException } from "./coverage-gate";

/**
 * Files exempt from the per-file floor, each with a reason and its measured floor.
 * A last resort for code a test cannot reach.
 */
export const COVERAGE_EXCEPTIONS: readonly CoverageException[] = [];
