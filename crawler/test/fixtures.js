// Sample emails shaped like what Google Calendar, Outlook/Teams and normal mail clients send.
const crlf = s => s.replace(/\r?\n/g, '\r\n');

const googleIcs = `BEGIN:VCALENDAR
PRODID:-//Google Inc//Google Calendar 70.9054//EN
VERSION:2.0
CALSCALE:GREGORIAN
METHOD:REQUEST
BEGIN:VTIMEZONE
TZID:Asia/Kolkata
X-LIC-LOCATION:Asia/Kolkata
BEGIN:STANDARD
TZOFFSETFROM:+0530
TZOFFSETTO:+0530
TZNAME:IST
DTSTART:19700101T000000
END:STANDARD
END:VTIMEZONE
BEGIN:VEVENT
DTSTART;TZID=Asia/Kolkata:20261020T103000
DTEND;TZID=Asia/Kolkata:20261020T111500
DTSTAMP:20261016T120000Z
ORGANIZER;CN=Ravi Kumar:mailto:ravi@tcsa.in
UID:7kq2abc123@google.com
ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;CN=Ravi Kumar:mailto:ravi@tcsa.in
ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=me@ourco.in:mailto:me@ourco.in
X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij
DESCRIPTION:Join with Google Meet: https://meet.google.com/abc-defg-hij
SEQUENCE:0
STATUS:CONFIRMED
SUMMARY:ISO 27001 joint offering - intro
END:VEVENT
END:VCALENDAR`;

export const fixtures = {
  googleInvite: crlf(`From: Ravi Kumar <ravi@tcsa.in>
To: me@ourco.in
Subject: Invitation: ISO 27001 joint offering - intro @ Tue Oct 20, 2026 10:30am - 11:15am (IST)
Date: Fri, 16 Oct 2026 12:00:00 +0000
Message-ID: <invite-1@google.com>
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="b1"

--b1
Content-Type: multipart/alternative; boundary="b2"

--b2
Content-Type: text/plain; charset=UTF-8

You have been invited to the following event.
Join with Google Meet: https://meet.google.com/abc-defg-hij

--b2
Content-Type: text/calendar; charset=UTF-8; method=REQUEST

${googleIcs}
--b2--

--b1
Content-Type: application/ics; name="invite.ics"
Content-Disposition: attachment; filename="invite.ics"

${googleIcs}
--b1--
`),

  recurringTeams: crlf(`From: Alliance Team <alliances@automationanywhere.com>
To: me@ourco.in
Subject: Weekly partner sync
Date: Fri, 16 Oct 2026 08:00:00 +0000
Message-ID: <teams-1@automationanywhere.com>
MIME-Version: 1.0
Content-Type: multipart/alternative; boundary="b1"

--b1
Content-Type: text/plain; charset=utf-8

Microsoft Teams meeting
Join: https://teams.microsoft.com/l/meetup-join/19%3ameeting_ABC%40thread.v2/0?context=%7b%22Tid%22%3a%22x%22%7d

--b1
Content-Type: text/calendar; charset="utf-8"; method=REQUEST

BEGIN:VCALENDAR
METHOD:REQUEST
PRODID:Microsoft Exchange Server 2010
VERSION:2.0
BEGIN:VTIMEZONE
TZID:India Standard Time
BEGIN:STANDARD
DTSTART:16010101T000000
TZOFFSETFROM:+0530
TZOFFSETTO:+0530
END:STANDARD
END:VTIMEZONE
BEGIN:VEVENT
ORGANIZER;CN=Alliance Team:mailto:alliances@automationanywhere.com
ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=me@ourco.in:mailto:me@ourco.in
RRULE:FREQ=WEEKLY;COUNT=4;BYDAY=WE
EXDATE;TZID=India Standard Time:20261028T150000
UID:weekly-aa-sync@automationanywhere.com
SUMMARY:Weekly partner sync
DTSTART;TZID=India Standard Time:20261021T150000
DTEND;TZID=India Standard Time:20261021T153000
DTSTAMP:20261016T080000Z
LOCATION:Microsoft Teams Meeting
X-MICROSOFT-SKYPETEAMSMEETINGURL:https://teams.microsoft.com/l/meetup-join/19%3ameeting_ABC%40thread.v2/0?context=%7b%22Tid%22%3a%22x%22%7d
STATUS:CONFIRMED
END:VEVENT
END:VCALENDAR
--b1--
`),

  cancelInvite: crlf(`From: Alliance Team <alliances@automationanywhere.com>
To: me@ourco.in
Subject: Canceled: Weekly partner sync
Date: Sat, 17 Oct 2026 06:00:00 +0000
Message-ID: <teams-cancel@automationanywhere.com>
MIME-Version: 1.0
Content-Type: text/calendar; charset="utf-8"; method=CANCEL

BEGIN:VCALENDAR
METHOD:CANCEL
VERSION:2.0
BEGIN:VEVENT
ORGANIZER:mailto:alliances@automationanywhere.com
RRULE:FREQ=WEEKLY;COUNT=4;BYDAY=WE
UID:weekly-aa-sync@automationanywhere.com
SUMMARY:Canceled: Weekly partner sync
DTSTART;TZID=Asia/Kolkata:20261021T150000
DTEND;TZID=Asia/Kolkata:20261021T153000
DTSTAMP:20261017T060000Z
STATUS:CANCELLED
END:VEVENT
END:VCALENDAR
`),

  plainText: crlf(`From: Hitesh <hitesh@certpro.com>
To: me@ourco.in
Subject: Re: SOC 2 referral partnership
Date: Sat, 17 Oct 2026 07:30:00 +0000
Message-ID: <plain-1@certpro.com>
MIME-Version: 1.0
Content-Type: text/plain; charset=utf-8

Hi,

Thanks for the note. Could we do a quick call on Tuesday at 3 pm IST to discuss the referral model?
If that does not work, Wednesday 11 am is also fine.

Zoom: https://zoom.us/j/1234567890

Regards,
Hitesh
`),

  newsletter: crlf(`From: Vendor News <news@example-vendor.com>
To: me@ourco.in
Subject: Join our webinar this Thursday!
Date: Sat, 17 Oct 2026 05:00:00 +0000
Message-ID: <nl-1@example-vendor.com>
List-Unsubscribe: <https://example-vendor.com/unsub>
MIME-Version: 1.0
Content-Type: text/plain; charset=utf-8

Register for our cloud webinar on Zoom: https://zoom.us/j/999888777
`),
};
