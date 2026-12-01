-- Seed data: dropdown lists + current partners (exported from the local CRM on 2026-10-17)

insert into public.lists (name, items, sort) values
  ('Meeting Type', array['Introduction', 'Solution Discussion', 'Review', 'Demo', 'Negotiation', 'Escalation']::text[], 0),
  ('Mode', array['In-person', 'Online', 'Phone']::text[], 1),
  ('Category', array['Document', 'Proposal', 'Pricing', 'Demo', 'Technical Info', 'Introduction', 'Follow-up']::text[], 2),
  ('Direction', array['We → Partner', 'Partner → Us', 'Joint']::text[], 3),
  ('Action Status', array['Open', 'In Progress', 'Done', 'On Hold']::text[], 4),
  ('Solution Area', array['Oracle EBS', 'Oracle Fusion', 'Oracle NetSuite', 'PeopleSoft', 'JD Edwards', 'SAP', 'Other ERP', 'HIMS', 'AI Automation', 'Cloud / OCI', 'Other']::text[], 5),
  ('Opp Stage', array['Identified', 'Exploring', 'Proposal', 'Negotiation', 'Converted', 'Dropped']::text[], 6),
  ('Engagement Type', array['Implementation', 'Support', 'Resale', 'Joint Bid', 'Referral', 'Staffing']::text[], 7),
  ('Engagement Status', array['On Track', 'At Risk', 'Delayed', 'On Hold', 'Completed']::text[], 8),
  ('Partnership Type', array['Technology', 'Implementation', 'Reseller', 'Referral', 'Consulting']::text[], 9),
  ('Agreement', array['None', 'NDA', 'MoU', 'Contract']::text[], 10),
  ('Prospect Stage', array['New lead', 'In discussion', 'NDA sent', 'NDA under review', 'On hold', 'Not pursuing']::text[], 11),
  ('Follow-up Channel', array['Email', 'Call', 'Meeting', 'WhatsApp', 'LinkedIn', 'Other']::text[], 12),
  ('Follow-up Status', array['Pending', 'Snoozed', 'Done', 'Dismissed']::text[], 13)
on conflict (name) do update set items = excluded.items, sort = excluded.sort;

-- Current companies: all prospects (no NDA signed yet), confirmed 2026-10-17
insert into public.partners (id, kind, prospect_stage, company, website, focus_areas) values
  ('PT-003', 'prospect', 'In discussion', 'Toshi Consulting', 'https://toshiconsulting.com', 'IT solutions: AI, DevOps, cybersecurity, cloud'),
  ('PT-004', 'prospect', 'In discussion', 'TCSA (Tranquility Cybersecurity)', 'https://tcsa.in', 'Compliance consulting: ISO 27001, SOC 2, HIPAA, DPDP Act'),
  ('PT-005', 'prospect', 'In discussion', 'TNV', 'https://tnvcert.com', 'ISO / management system certification'),
  ('PT-006', 'prospect', 'In discussion', 'BSI (British Standards Institution)', 'https://www.bsigroup.com', 'Standards, ISO certification, assurance and training'),
  ('PT-007', 'prospect', 'In discussion', 'TopCertifier', 'https://www.topcertifier.com', 'ISO, CE Mark, HACCP and VAPT certification consulting'),
  ('PT-008', 'prospect', 'In discussion', 'NicheBrains', 'https://nichebrains.ai', 'AI-powered digital transformation platform for SMEs'),
  ('PT-009', 'prospect', 'In discussion', 'Automation Anywhere', 'https://www.automationanywhere.com', 'Agentic automation / RPA platform'),
  ('PT-010', 'prospect', 'In discussion', 'PECB Malaysia', 'https://pecb.com', 'ISO training and professional certification (PECB courses)'),
  ('PT-011', 'prospect', 'In discussion', 'SoftExpert', 'https://www.softexpert.com', 'Business management software: GRC, QMS, documents, process automation'),
  ('PT-012', 'prospect', 'In discussion', 'Reset AI', 'https://reset-ai.com', 'Decision intelligence for the process industry (website to be confirmed)'),
  ('PT-013', 'prospect', 'In discussion', 'CertPro', 'https://certpro.com', 'SOC 2, ISO 27001, HIPAA and GDPR compliance audits')
on conflict (id) do nothing;

select setval('public.partners_seq', greatest(13, (select coalesce(max(split_part(id, '-', 2)::int), 0) from public.partners)));
