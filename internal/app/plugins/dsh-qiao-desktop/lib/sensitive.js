import { redact } from "../../dsh-qiao-guard/lib/redact.js";

const MAX_TEXT = 4000;

function safetyText(text) {
  return text.normalize("NFKC").replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, "");
}

/** 这段字像不像带着密码、验证码、密钥：像就不往外传（lib/screen-words.js）。 */
export function sensitive(text) {
  const input = safetyText(text);
  return input.length > MAX_TEXT ||
    redact(input) !== input ||
    /(?:验证码|密码|口令|秘钥|密钥)\s*(?:是|为|[:=])\s*\S|(?:验证码|密码|口令)\s*\d{4,}|\d{4,8}\s*(?:是|为).{0,12}验证码|(?:verification|security|login|one-time)\s+(?:pass)?code\D{0,12}\d{4,}/iu.test(input);
}
