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
      includeSent: env('INCLUDE_SENT', 'true') !== 'false', // also read the Sent folder, found automatically
    },
    supabase: {
      url: env('SUPABASE_URL'),
      key: env('SUPABASE_SERVICE_ROLE_KEY', env('SUPABASE_SECRET_KEY')),
    },
    ai: {
      geminiKey: env('GEMINI_API_KEY'),
      geminiModel: env('GEMINI_MODEL', 'gemini-3.8-flash'),
      // Backup when the main model is busy or at its free-tier limit; "none" turns it off
      geminiFallbackModel: env('GEMINI_FALLBACK_MODEL', 'gemini-3.5-flash-lite').replace(/^none$/i, ''),
      geminiMinIntervalMs: int('GEMINI_MIN_INTERVAL_MS', 12500), // main model's free tier allows about 5 requests a minute
      grokKey: env('XAI_API_KEY', env('GROK_API_KEY')),
      grokModel: env('GROK_MODEL', 'grok-3-mini'),
      minIntervalMs: int('AI_MIN_INTERVAL_MS', 4500), // backup model and Grok: stays under free-tier requests-per-minute limits
      maxCallsPerRun: int('AI_MAX_CALLS_PER_RUN', 40),
      maxBodyChars: int('AI_MAX_BODY_CHARS', 6000),
      requestTimeoutMs: int('AI_TIMEOUT_MS', 45000), // give up on one AI request after this long
    },
    timezone: env('MAIL_TIMEZONE', 'Asia/Kolkata'),
    lookbackDays: int('LOOKBACK_DAYS', 21),     // first run only: how far back to read
    lookaheadDays: int('LOOKAHEAD_DAYS', 90),   // how far ahead to expand recurring invites
    maxMessagesPerRun: int('MAX_MESSAGES_PER_RUN', 400),
    maxMessageBytes: int('MAX_MESSAGE_BYTES', 15 * 1024 * 1024),
    // Stop starting new emails after this long and save progress, well inside the workflow's time limit
    maxRunMs: int('MAX_RUN_MINUTES', 11) * 60 * 1000,
  };
}
