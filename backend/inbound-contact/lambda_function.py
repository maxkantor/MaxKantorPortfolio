import json
import os
import uuid
import urllib.parse
from datetime import datetime, timezone
from email import policy
from email.parser import BytesParser
from email.utils import parseaddr

import boto3

ses = boto3.client("ses")
s3 = boto3.client("s3")
ssm = boto3.client("ssm")
dynamodb = boto3.resource("dynamodb")

SSM_FROM = "/maxkantorportfolio/email/from"
SSM_FORWARD = "/maxkantorportfolio/email/forward-to"
SSM_SOURCE_NAME = "/maxkantorportfolio/email/source-name"
TABLE_NAME = os.environ.get("MESSAGES_TABLE", "maxkantorportfolio-contact")


def _load_config():
    response = ssm.get_parameters(
        Names=[SSM_FROM, SSM_FORWARD, SSM_SOURCE_NAME],
        WithDecryption=True,
    )
    values = {item["Name"]: item["Value"] for item in response.get("Parameters", [])}
    from_email = values.get(SSM_FROM) or os.environ.get(
        "CONTACT_EMAIL", "contact@maxkantorportfolio.com"
    )
    forward_raw = values.get(SSM_FORWARD) or os.environ.get(
        "FORWARD_TO_EMAIL", "mykantor@bellsouth.net,maximkantor@gmail.com"
    )
    forward_to = [
        item.strip()
        for item in forward_raw.replace(";", ",").split(",")
        if item.strip()
    ]
    source_name = values.get(SSM_SOURCE_NAME) or "Max Kantor"
    return from_email, forward_to, source_name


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
    contact_email, forward_to, source_name = _load_config()
    table = dynamodb.Table(TABLE_NAME)

    for record in event["Records"]:
        bucket = record["s3"]["bucket"]["name"]
        key = urllib.parse.unquote_plus(record["s3"]["object"]["key"])

        try:
            response = s3.get_object(Bucket=bucket, Key=key)
            email_content = response["Body"].read()
            msg = BytesParser(policy=policy.default).parsebytes(email_content)

            subject = msg.get("Subject", "No Subject")
            from_addr = msg.get("From", "Unknown")
            to_addr = msg.get("To", contact_email)
            from_name, reply_email = parseaddr(from_addr)

            text_body, html_body = _extract_bodies(msg)
            if not text_body and html_body:
                text_body = "HTML message received. Open the HTML version in the portfolio inbox."

            message_id = str(uuid.uuid4())
            created_at = datetime.now(timezone.utc).isoformat()
            table.put_item(
                Item={
                    "id": message_id,
                    "createdAt": created_at,
                    "direction": "inbound",
                    "source": "email",
                    "status": "new",
                    "fromName": from_name or "",
                    "fromEmail": reply_email or from_addr,
                    "toEmail": contact_email,
                    "replyTo": reply_email or "",
                    "subject": subject,
                    "textBody": text_body or "",
                    "htmlBody": html_body or "",
                    "threadId": (reply_email or from_addr).lower(),
                    "s3Key": key,
                }
            )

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
                f"Reply as {contact_email} from https://maxkantorportfolio.com/admin/login\n"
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
                        f"<hr><p>Reply as {contact_email} from "
                        f"<a href=\"https://maxkantorportfolio.com/admin/login\">the portfolio CRM</a>.</p>"
                    ),
                    "Charset": "UTF-8",
                }

            send_kwargs = {
                "Source": f"{source_name} <{contact_email}>",
                "Destination": {"ToAddresses": forward_to},
                "Message": message,
            }
            if reply_email:
                send_kwargs["ReplyToAddresses"] = [reply_email]

            ses.send_email(**send_kwargs)
            print(f"Forwarded {key} from {from_addr} to {', '.join(forward_to)}")
        except Exception as exc:
            print(f"Error processing email {key}: {exc}")
            raise

    return {"statusCode": 200, "body": json.dumps("Emails forwarded successfully")}
