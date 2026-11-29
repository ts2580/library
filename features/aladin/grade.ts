// Older stock rows repeated a grade when the listing nested two grade badges.
export function normalizedUsedGrade(value: string): string {
  return value.trim().replace(/^(최상|상|중|하)(?:\s*\1)+$/, "$1");
}
