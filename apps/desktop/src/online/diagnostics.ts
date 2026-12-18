export function sanitizeDiagnostic(text: string) {
  return text
    .replace(/\b(?:TDM|TMOD|STR)\d+\.[A-Za-z0-9_-]+/gi, '[convite]')
    .replace(/\bTANDEM_SESSION_PROOF\s*=\s*\S+/gi, '[segredo]')
    .replace(/\b(?:https?|steam):\/\/\S+/gi, '[link]')
    .replace(/\b(?:sk-[\w-]{6,}|gh[pousr]_[\w-]{6,}|eyJ[\w.-]{10,})\b/g, '[segredo]')
    .replace(/\b(?:api[ _-]?key|token|authorization|password|secret)\s*[:=]\s*(?:bearer\s+)?\S+/gi, '[segredo]')
    .replace(/(?:[A-Z]:[\\/]|\\\\|\/(?:home|mnt|Users)\/)[^\r\n]*/gi, '[caminho]')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '[IP]')
    .replace(/(?<![\w:])(?:[0-9a-f]{1,4}:){2,}[0-9a-f:]+|::[0-9a-f:]+/gi, '[IP]')
    .replace(/\b\d{17}\b/g, '[Steam ID]')
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[contato]');
}

export class DiagnosticLog {
  private entries: string[] = [];

  add(message: string) {
    this.entries.push(new Date().toISOString() + ' ' + message);
    if (this.entries.length > 100) this.entries.shift();
  }

  export() {
    return sanitizeDiagnostic(this.entries.join('\n'));
  }
}
