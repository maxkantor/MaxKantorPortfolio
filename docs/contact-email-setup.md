# contact@maxkantorportfolio.com

## How mail works

- Public address: `contact@maxkantorportfolio.com`
- From / forward settings live in SSM, not source code:
  - `/maxkantorportfolio/email/from`
  - `/maxkantorportfolio/email/forward-to`
  - `/maxkantorportfolio/email/source-name`
- Inbound mail and contact-form submissions are forwarded to every address in `forward-to`
  (`mykantor@bellsouth.net` and `maximkantor@gmail.com`).
- Copies are also stored for the private inbox.

## Best way to send and reply as contact@

Use the private portfolio CRM:

`https://maxkantorportfolio.com/admin/login`

1. Sign in with SSM `/maxkantorportfolio/admin/email` and `/maxkantorportfolio/admin/password`.
2. Review contacts and the activity feed.
3. Open a contact thread and reply. The recipient sees `From: Max Kantor <contact@maxkantorportfolio.com>`.
4. Use **New email** to start a conversation from `contact@`.

This is the recommended path. BellSouth/Outlook cannot send as the custom domain, and Gmail Send mail as is optional only.

Personal inboxes still receive forwarded copies, so nothing is missed if the inbox page is closed.

## Change forwarding later

Update the SSM parameter, no code deploy required:

```text
/maxkantorportfolio/email/forward-to = mykantor@bellsouth.net,maximkantor@gmail.com
```

## Notes

- SES receipt rule TLS is Optional so Yahoo/BellSouth can deliver to `contact@`.
- Do not commit admin passwords or SMTP secrets.
- Lambda reads SSM at runtime and caches values for about one minute.
