# contact@maxkantorportfolio.com setup

## Recommendation (implemented)

**Amazon SES inbound + Lambda forward** — effectively free for personal volume, and matches infrastructure already used on your other domains.

| Option | Receive | Reply as contact@ | Cost | Notes |
|---|---|---|---|---|
| **SES + Lambda forward (chosen)** | Yes → `mykantor@bellsouth.net` | Yes via Gmail/Thunderbird + SES SMTP | ~$0 (pennies at scale) | Domain already verified; MX on Route 53 |
| Cloudflare Email Routing | Yes | Needs separate SMTP | Free | Requires moving DNS to Cloudflare |
| Google Workspace / WorkMail | Full mailbox | Native | Paid | Not free |
| ImprovMX free | Yes | Limited / paid to send | Free inbound | Extra vendor; weaker fit with AWS DNS |

## What was deployed

1. **MX** `maxkantorportfolio.com` → `10 inbound-smtp.us-east-1.amazonaws.com`
2. **SES receipt rule** `maxkantorportfolio-contact-inbound` on rule set `INBOUND_MAIL`
3. **S3** `maxkantorportfolio-inbound-mail-718522948657` (prefix `contact/`, 30-day expiry)
4. **Lambda** `maxkantorportfolio-forward-contact` forwards to `mykantor@bellsouth.net` with **Reply-To = original sender**
5. **SMTP IAM user** `ses-smtp-contact-maxkantorportfolio` for sending/replying as `contact@`
6. Site mailto links updated to `contact@maxkantorportfolio.com`
7. Contact form notifications now send **from** `contact@maxkantorportfolio.com`

SMTP credentials are saved locally (gitignored):

`.local/ses-smtp-contact-credentials.txt`

## Receive (works automatically)

Anyone emails `contact@maxkantorportfolio.com` → SES stores in S3 → Lambda forwards to BellSouth.

Hitting **Reply** in BellSouth responds to the **original sender** (Reply-To is set).

## Reply / send as contact@ (one-time Gmail setup)

BellSouth webmail cannot easily SMTP-send as `contact@`. Use Gmail (or Thunderbird):

1. Open Gmail → **Settings** → **See all settings** → **Accounts**
2. **Send mail as** → **Add another email address**
3. Name: `Max Kantor`
4. Email: `contact@maxkantorportfolio.com`
5. Uncheck treat as alias if you prefer (optional)
6. SMTP settings from `.local/ses-smtp-contact-credentials.txt`:
   - Server: `email-smtp.us-east-1.amazonaws.com`
   - Port: `587`
   - Username / Password: from that file
   - TLS: Yes
7. Verify the code Gmail sends (it will arrive via the new forwarder)

After that, choose `contact@maxkantorportfolio.com` when composing or replying.

### Thunderbird alternative

Add an outgoing SMTP server with the same SES SMTP settings and set the identity From address to `contact@maxkantorportfolio.com`.

## Test checklist

1. Wait ~5 minutes for MX propagation
2. Send a test message to `contact@maxkantorportfolio.com` from an external inbox
3. Confirm it arrives at `mykantor@bellsouth.net` with subject prefix `[contact@]`
4. Reply once (should go to original sender)
5. Complete Gmail Send mail as, then send a test **from** `contact@`

## Ops notes

- Code: `backend/inbound-contact/lambda_function.py`
- Do not commit `.local/` credentials
- Rotate SMTP keys in IAM if leaked: user `ses-smtp-contact-maxkantorportfolio`
