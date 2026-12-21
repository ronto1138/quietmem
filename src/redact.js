// Mask anything that looks like a secret before it is printed or injected.
// Transcripts often contain pasted keys; recall must never become a way to leak them.
// Add patterns here (with a test) when you meet a new key format.
//
// Two tiers:
//   STRONG   unambiguous formats. Redacted on output AND enough to reject a save_memory note or a distilled
//            proposal (looksLikeSecret).
//   GENERIC  long hex / long base64. Redacted on output, but NOT enough to reject anything: a 40-character
//            commit hash is hex too, and notes about commits are common.

export const STRONG_PATTERNS = [
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,                    // OpenAI, Anthropic (sk-ant-...), Stripe
  /\b(sk|rk)_(live|test)_[A-Za-z0-9]{16,}/g,              // Stripe, underscore form
  /\b(whsec|re|sb_secret|sb_publishable)_[A-Za-z0-9_-]{16,}/g, // webhooks, Resend, Supabase
  /\bEAA[A-Za-z0-9]{60,}/g,                               // Meta
  // password inside a database or queue URL; keeps "scheme://user:"
  /((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^:\s/@]+:)[^@\s]{1,}(?=@)/g,
  /\b(xai|gsk|pplx|nvapi|ghp|gho|ghs|github_pat|glpat|xox[abps])[-_][A-Za-z0-9_-]{16,}/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,                             // npm
  /\bAIza[0-9A-Za-z_-]{30,}/g,                            // Google
  /\bAKIA[0-9A-Z]{16}\b/g,                                // AWS access key id
  /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{8,}/g,              // JWT
  /\b\d{8,10}:[A-Za-z0-9_-]{30,}/g,                       // Telegram bot token
  /\bhttps:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]+/g, // Slack incoming webhook
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g,                 // Authorization header value
  // private key block; a truncated one (no END line) is masked to the end of the text
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /((?:api[_-]?key|token|secret|password|passwd|contrase(?:ñ|n)a|pwd)["']?\s*[:=]\s*["']?)[^\s"',;|`]{8,}/gi,
];

export const GENERIC_PATTERNS = [
  /\b[A-Fa-f0-9]{40,}\b/g,                                // long hex
  /\b[A-Za-z0-9+_-]{48,}={0,2}(?![\w/])/g,                // long base64 (no "/" so paths and URLs survive)
];

export const SECRET_PATTERNS = [...STRONG_PATTERNS, ...GENERIC_PATTERNS];

// Keep the "key=" or "user:" prefix a pattern captured; the value becomes [REDACTED].
export const redact = s => SECRET_PATTERNS.reduce((t, re) => t.replace(re, (m, p1) =>
  (typeof p1 === 'string' && /[:=]["']?\s*["']?$/.test(p1) ? p1 : '') + '[REDACTED]'), String(s ?? ''));

export const looksLikeSecret = s => {
  const text = String(s ?? '');
  return STRONG_PATTERNS.some(re => { re.lastIndex = 0; const hit = re.test(text); re.lastIndex = 0; return hit; });
};
