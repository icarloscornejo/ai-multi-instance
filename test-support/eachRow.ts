// Runs one behaviour over a table of rows and reports every failing row, not only the first.
// For pure tables only: a table whose rows need a reset between them stays an `it.each`.
// The row arguments are loosely typed on purpose: rows of mixed shapes do not infer as tuples.
/* eslint-disable @typescript-eslint/no-explicit-any */
export function eachRow(rows: readonly (readonly any[])[], run: (...row: any[]) => void): void;
export function eachRow<T>(rows: readonly T[], run: (row: T) => void): void;
export function eachRow(rows: readonly unknown[], run: (...row: any[]) => void): void {
  const failures: string[] = [];
  for (const row of rows) {
    try {
      run(...(Array.isArray(row) ? row : [row]));
    } catch (error) {
      failures.push(describeFailure(row, error));
    }
  }
  report(rows.length, failures);
}

// The same for an async body; rows run one after the other, never in parallel.
export async function eachRowAsync(rows: readonly (readonly any[])[], run: (...row: any[]) => Promise<void>): Promise<void>;
export async function eachRowAsync<T>(rows: readonly T[], run: (row: T) => Promise<void>): Promise<void>;
export async function eachRowAsync(rows: readonly unknown[], run: (...row: any[]) => Promise<void>): Promise<void> {
  const failures: string[] = [];
  for (const row of rows) {
    try {
      await run(...(Array.isArray(row) ? row : [row]));
    } catch (error) {
      failures.push(describeFailure(row, error));
    }
  }
  report(rows.length, failures);
}

function describeFailure(row: unknown, error: unknown): string {
  return `row ${JSON.stringify(row)}: ${error instanceof Error ? error.message : String(error)}`;
}

function report(total: number, failures: string[]): void {
  if (failures.length > 0) throw new Error(`${failures.length} of ${total} rows failed\n${failures.join("\n")}`);
}
