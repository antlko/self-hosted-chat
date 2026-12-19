/** App-lock passphrase rules, applied only when SETTING a passphrase (never when unlocking, so older short passphrases still open). */
export const PASS_MIN_LEN = 12;
export type PassphraseProblem = 'short' | 'repeat' | 'common';

// Common passwords and keyboard walks, lower case, 12+ characters are caught by length only if listed here, so the list holds the typical ones too.
const COMMON = new Set([
  'password', 'password1', 'password12', 'password123', 'password1234', 'password12345', 'passw0rd', 'passw0rd123', 'p@ssw0rd', 'p@ssword', 'p@ssword123', 'pa$$w0rd',
  '123456', '1234567', '12345678', '123456789', '1234567890', '12345678901', '123456789012', '1234567890123', '12345678901234', '123456789012345', '111111111111', '000000000000', '123123123123', '121212121212',
  'qwerty', 'qwerty123', 'qwertyuiop', 'qwertyuiop123', 'qwertyuiopasdf', 'qwertyuiopasdfghjkl', 'qwertyuiop[]', 'qwerty123456', 'qwertyqwerty', 'qwertyuiopasdfghjklzxcvbnm', 'asdfghjkl', 'asdfghjklqwerty', 'asdfghjkl123', 'asdfghjklzxcv', 'asdfasdfasdf', 'zxcvbnm', 'zxcvbnm123', 'zxcvbnmasdfg', '1qaz2wsx3edc', '1qaz2wsx3edc4rfv', '1q2w3e4r5t6y', '1q2w3e4r5t6y7u', 'qazwsxedcrfv', 'qazwsxedc123', 'zaq12wsxcde3', '1qazxsw23edc', 'q1w2e3r4t5y6', 'qwe123qwe123', 'qweasdzxc123', 'qwertyasdfgh', 'asdf1234asdf', '1234qwer1234', 'qwer1234qwer', 'abcdefghijkl', 'abcdefghijklmnop', 'abcd1234abcd', 'abc123abc123', 'abcabcabcabc', 'abcdefg12345',
  'йцукенгшщзх', 'йцукен123456', 'фывапролджэ', 'ячсмитьбю',
  'iloveyou', 'iloveyou123', 'iloveyou1234', 'iloveyouiloveyou', 'letmein', 'letmein123', 'letmein12345', 'welcome', 'welcome123', 'welcome12345', 'welcome1234', 'admin', 'admin123', 'admin1234', 'admin12345', 'administrator', 'administrator1', 'changeme', 'changeme123', 'changemenow', 'trustno1', 'trustno1trustno1', 'superman', 'batman', 'football', 'baseball', 'monkey', 'dragon', 'master', 'sunshine', 'princess', 'shadow', 'whatever', 'starwars', 'freedom', 'passpass', 'passwordpassword', 'mypassword', 'mypassword123', 'mypassword1234', 'mypassphrase', 'thepassword', 'secretsecret', 'secret123', 'secret1234', 'secret12345', 'supersecret', 'supersecret123', 'topsecret', 'topsecret123', 'login', 'login123', 'loginlogin1', 'qwertypassword', 'passwordqwerty', 'password1password1', 'selfhostedchat', 'self-hosted-chat', 'selfhostedchat123', 'chatchatchat', 'chatpassword', 'applock', 'applock123', 'applockapplock', 'unlockunlock', 'correcthorsebatterystaple',
  'парольпароль', 'пароль123456', 'пароль', 'привет123456', 'мойпароль', 'мойпароль123', 'qwerty1234567', 'password!123', 'password!1234', 'password@123', 'password#123', 'welcome@123', 'admin@123', 'admin@1234',
]);

/** Null when acceptable; otherwise why not. NFKC first (so full-width and compatibility forms count as what they look like). */
export function passphraseProblem(s: string): PassphraseProblem | null {
  const n = s.normalize('NFKC');
  const chars = [...n];
  if (chars.length < PASS_MIN_LEN) return 'short';
  if (chars.every((c) => c === chars[0])) return 'repeat';
  if (COMMON.has(n.trim().toLowerCase())) return 'common';
  return null;
}
