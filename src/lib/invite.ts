// Convite do app: sinal://sala/CODE abre o Sinal direto na sala (quem tem o app
// instalado). O link https continua sendo o convite padrão, porque funciona para quem
// ainda não instalou. Este formato é o mesmo que electron/deep-link.js lê.
export function appInviteLink(code: string): string {
  return `sinal://sala/${code.trim().toUpperCase()}`
}
