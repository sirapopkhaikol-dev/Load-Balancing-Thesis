/** ความกว้างบนจอ สระบน/ล่างและวรรณยุกต์ไทยไม่กินที่ จึงใช้ .length จัดคอลัมน์ไม่ได้ */
export const displayWidth = (s: string) => [...s].filter((c) => !/\p{Mn}/u.test(c)).length;

export function table(rows: readonly (readonly string[])[]): string {
  const widths = rows[0]!.map((_, col) => Math.max(...rows.map((r) => displayWidth(r[col]!))));
  return rows
    .map((r) => r.map((cell, col) => cell + ' '.repeat(widths[col]! - displayWidth(cell))).join('  ').trimEnd())
    .join('\n');
}
