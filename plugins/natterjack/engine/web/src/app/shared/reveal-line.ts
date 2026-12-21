/**
 * Whether the code editor should mark and scroll to a line on a load: once per file and line, so
 * a reload of the same file (after a save or cancel) leaves the view where the person is.
 * `revealed` is the editor's mark of the last line it revealed; the result carries the new one.
 */
export function revealOnLoad(revealed: string | null, id: string, line: number | null): { reveal: boolean; revealed: string | null } {
  if (line == null) return { reveal: false, revealed: null };
  const mark = id + '\n' + line;
  return { reveal: mark !== revealed, revealed: mark };
}

/**
 * Whether to reveal when the line input changes. Only when the view already shows the current
 * document (`shownKey === docKey`): while a new document is still loading, the view holds the old
 * one, so this leaves `revealed` alone and the load reveals the line it reads when it finishes.
 */
export function revealOnLineChange(revealed: string | null, shownKey: string, docKey: string, id: string, line: number | null): { reveal: boolean; revealed: string | null } {
  if (shownKey !== docKey) return { reveal: false, revealed };
  return { reveal: true, revealed: revealOnLoad(null, id, line).revealed };
}
