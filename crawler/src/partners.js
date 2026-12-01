// Recognises which partner an email/invite belongs to, from email addresses.
export const FREE_MAIL = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.in', 'ymail.com', 'outlook.com', 'hotmail.com', 'live.com',
  'msn.com', 'icloud.com', 'me.com', 'aol.com', 'rediffmail.com', 'proton.me', 'protonmail.com', 'zoho.com',
  'zohomail.in', 'gmx.com', 'mail.com', 'yandex.com',
]);

export const hostOf = website => {
  try { return new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`).hostname.toLowerCase().replace(/^www\./, ''); }
  catch { return null; }
};
export const emailOf = s => {
  const m = String(s || '').toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/);
  return m ? m[0] : null;
};
export const domainOf = email => email?.split('@')[1] || null;

export function buildPartnerIndex(partners, ownEmail) {
  const ownDomain = domainOf(emailOf(ownEmail));
  const byEmail = new Map();
  const byDomain = new Map();

  function add(p) {
    if (!p?.id) return;
    const domains = new Set();
    const site = p.website && hostOf(p.website);
    if (site) domains.add(site);
    for (const d of String(p.email_domains || '').split(/[\s,;]+/)) {
      const h = d && hostOf(d.replace(/^@/, ''));
      if (h) domains.add(h);
    }
    const contact = emailOf(p.email);
    if (contact) {
      byEmail.set(contact, p.id);
      if (!FREE_MAIL.has(domainOf(contact))) domains.add(domainOf(contact));
    }
    for (const d of domains) if (d !== ownDomain && !FREE_MAIL.has(d)) byDomain.set(d, p.id);
  }

  for (const p of partners) add(p);

  /** Returns the first partner id matching any address, checked in the order given. */
  function match(addresses) {
    for (const a of addresses) {
      const email = emailOf(a);
      if (!email) continue;
      if (byEmail.has(email)) return byEmail.get(email);
      const host = domainOf(email);
      if (!host || host === ownDomain) continue;
      for (const [d, id] of byDomain) {
        if (host === d || host.endsWith(`.${d}`)) return id;
      }
    }
    return null;
  }
  return { match, add };
}
