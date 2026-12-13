export function appInviteLink(code: string): string {
  return `sinal://sala/${code.trim().toUpperCase()}`
}
