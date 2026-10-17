// All settings come from environment variables (GitHub Actions secrets/variables, or crawler/.env locally).
const env = (name, fallback = undefined) => {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
};
const int = (name, fallback) => {
  const n = parseInt(env(name, ''), 10);
  return Number.isFinite(n) ? n : fallback;
};

export function loadConfig() {
  return {
    imap: {
      host: env('IMAP_HOST', 'imap.hostinger.com'),
      port: int('IMAP_PORT', 993),
      secure: env('IMAP_SECURE', 'true') !== 'false',
      user: env('IMAP_USER'),
      password: env('IMAP_PASSWORD'),
      mailboxes: env('MAILBOXES', 'INBOX').split(',').map(s => s.trim()).filter(Boolean),
    },
    supabase: {
      url: env('SUPABASE_URL'),
      key: env('SUPABASE_SERVICE_ROLE_KEY', env('SUPABASE_SECRET_KEY')),
    },
    ai: {
      geminiKey: env('GEMINI_API_KEY'),
      geminiModel: env('GEMINI_MODEL', 'gemini-2.5-flash'),
      grokKey: env('XAI_API_KEY', env('GROK_API_KEY')),
      grokModel: env('GROK_MODEL', 'grok-3-mini'),
      minIntervalMs: int('AI_MIN_INTERVAL_MS', 4500), // stays under free-tier requests-per-minute limits
      maxCallsPerRun: int('AI_MAX_CALLS_PER_RUN', 40),
      maxBodyChars: int('AI_MAX_BODY_CHARS', 6000),
    },
    timezone: env('MAIL_TIMEZONE', 'Asia/Kolkata'),
    lookbackDays: int('LOOKBACK_DAYS', 21),     // first run only: how far back to read
    lookaheadDays: int('LOOKAHEAD_DAYS', 90),   // how far ahead to expand recurring invites
    maxMessagesPerRun: int('MAX_MESSAGES_PER_RUN', 400),
    maxMessageBytes: int('MAX_MESSAGE_BYTES', 15 * 1024 * 1024),
  };
}
