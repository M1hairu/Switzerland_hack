// Redact secrets from a log line before it is printed.
// A hex run of 64+ characters is a seed or a key unless the caller lists it in
// publicHex (a tx hash). A PEM block whose label contains KEY is hidden, body
// included. A 40-hex address and a short amount are left as they are.
// A BIP39 mnemonic is hidden three ways: the value of a JSON "mnemonic" key, the
// value of QORE_MNEMONIC=, and any run of 12+ space-separated lowercase 3–8 letter words.

const HEX_RUN = /[0-9a-fA-F]{64,}/g;
const JSON_MNEMONIC = /("mnemonic"\s*:\s*)"[^"]*"/gi;
const ENV_MNEMONIC = /(QORE_MNEMONIC=)(?:"[^"]*"|'[^']*'|\S+)/g;
const WORD_RUN = /\b[a-z]{3,8}(?: +[a-z]{3,8}){11,}\b/g;
// Closed armor: -----BEGIN … KEY----- through -----END … KEY-----.
const PEM_CLOSED = /-----BEGIN[ \t]+[^-]*?KEY[ \t]*-----[\s\S]*?-----END[ \t]+[^-]*?KEY[ \t]*-----/gi;
// Header with no END. Body lines are entirely base64, so a following
// sentence ("next ok") is not swallowed with the key.
const PEM_OPEN = /-----BEGIN[ \t]+[^-]*?KEY[ \t]*-----(?:\r?\n(?:[A-Za-z0-9+/=]+(?:\r?\n|$))*)?/gi;

function listedHex(publicHex) {
  const allowed = new Set();
  for (const entry of publicHex) {
    allowed.add(String(entry).trim().replace(/^0x/i, "").toLowerCase());
  }
  return allowed;
}

function redactPem(text) {
  return text.replace(PEM_CLOSED, "[redacted]").replace(PEM_OPEN, (block) => (
    block.endsWith("\n") ? "[redacted]\n" : "[redacted]"
  ));
}

/**
 * @param {string} line
 * @param {{ publicHex?: string[] }} [opts]
 * @returns {string}
 */
export function redact(line, { publicHex = [] } = {}) {
  const allowed = listedHex(publicHex);
  const hidden = redactPem(String(line))
    .replace(JSON_MNEMONIC, '$1"[redacted]"')
    .replace(ENV_MNEMONIC, "$1[redacted]")
    .replace(WORD_RUN, "[redacted]");
  return hidden.replace(HEX_RUN, (run) => (allowed.has(run.toLowerCase()) ? run : "[redacted]"));
}
