import json
import os
import urllib.parse
from email import policy
from email.parser import BytesParser
from email.utils import parseaddr

import boto3

ses = boto3.client("ses")
s3 = boto3.client("s3")

FORWARD_TO_EMAIL = os.environ.get("FORWARD_TO_EMAIL", "mykantor@bellsouth.net")
CONTACT_EMAIL = os.environ.get("CONTACT_EMAIL", "contact@maxkantorportfolio.com")


def _extract_bodies(msg):
    text_body = ""
    html_body = ""

    if msg.is_multipart():
        for part in msg.walk():
            content_type = part.get_content_type()
            disposition = str(part.get("Content-Disposition", "")).lower()
            if "attachment" in disposition:
                continue

            payload = part.get_payload(decode=True)
            if not payload:
                continue

            decoded = payload.decode("utf-8", errors="ignore")
            if content_type == "text/plain" and not text_body:
                text_body = decoded
            elif content_type == "text/html" and not html_body:
                html_body = decoded
    else:
        payload = msg.get_payload(decode=True)
        if payload:
            decoded = payload.decode("utf-8", errors="ignore")
            if msg.get_content_type() == "text/html":
                html_body = decoded
            else:
                text_body = decoded

    return text_body, html_body


def lambda_handler(event, context):
    for record in event["Records"]:
        bucket = record["s3"]["bucket"]["name"]
        key = urllib.parse.unquote_plus(record["s3"]["object"]["key"])

        try:
            response = s3.get_object(Bucket=bucket, Key=key)
            email_content = response["Body"].read()
            msg = BytesParser(policy=policy.default).parsebytes(email_content)

            subject = msg.get("Subject", "No Subject")
            from_addr = msg.get("From", "Unknown")
            to_addr = msg.get("To", CONTACT_EMAIL)
            _, reply_email = parseaddr(from_addr)

            text_body, html_body = _extract_bodies(msg)
            if not text_body and html_body:
                text_body = "HTML message received. Open the HTML version below if available."

            forwarded_subject = f"[contact@] {subject}"
            forwarded_text = (
                f"Original From: {from_addr}\n"
                f"Original To: {to_addr}\n"
                f"Original Subject: {subject}\n"
                f"\n"
                f"--- Original Message ---\n"
                f"\n"
                f"{text_body}\n"
                f"\n"
                f"---\n"
                f"Reply to this email to respond to the original sender.\n"
                f"To send as {CONTACT_EMAIL}, use Gmail Send mail as + SES SMTP "
                f"(see docs/contact-email-setup.md).\n"
            )

            message = {
                "Subject": {"Data": forwarded_subject, "Charset": "UTF-8"},
                "Body": {"Text": {"Data": forwarded_text, "Charset": "UTF-8"}},
            }

            if html_body:
                message["Body"]["Html"] = {
                    "Data": (
                        f"<p><strong>Original From:</strong> {from_addr}<br>"
                        f"<strong>Original To:</strong> {to_addr}<br>"
                        f"<strong>Original Subject:</strong> {subject}</p>"
                        f"<hr>{html_body}"
                        f"<hr><p>Reply to this email to respond to the original sender.</p>"
                    ),
                    "Charset": "UTF-8",
                }

            send_kwargs = {
                "Source": CONTACT_EMAIL,
                "Destination": {"ToAddresses": [FORWARD_TO_EMAIL]},
                "Message": message,
            }
            if reply_email:
                send_kwargs["ReplyToAddresses"] = [reply_email]

            ses.send_email(**send_kwargs)
            print(f"Forwarded {key} from {from_addr} to {FORWARD_TO_EMAIL}")
        except Exception as exc:
            print(f"Error processing email {key}: {exc}")
            raise

    return {"statusCode": 200, "body": json.dumps("Emails forwarded successfully")}
