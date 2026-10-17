// Which IMAP folders to read: the configured ones plus, by default, the Sent folder.

const SENT_NAMES = /^(inbox[./])?(sent|sent items|sent messages|sent mail)$/i;

/**
 * Finds the Sent folder in an IMAP folder list (ImapFlow `client.list()` entries).
 * Prefers the folder the server flags as \Sent; falls back to common names (INBOX.Sent, Sent Items, …).
 */
export function findSentMailbox(list) {
  const usable = list.filter(m => !m.flags?.has?.('\\Noselect'));
  return (usable.find(m => m.specialUse === '\\Sent') || usable.find(m => SENT_NAMES.test(m.path)))?.path || null;
}

export function mailboxesToRead(configured, list, { includeSent = true } = {}) {
  const out = [...configured];
  const sent = includeSent ? findSentMailbox(list) : null;
  if (sent && !out.some(m => m.toLowerCase() === sent.toLowerCase())) out.push(sent);
  return out;
}
