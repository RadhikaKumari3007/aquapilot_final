"""
AquaPilot Citizen Notification Interface
Provides pluggable email (SMTP) and SMS (webhook) dispatch.
Honest reporting: never marks a notification as 'sent' unless an external provider
explicitly confirms delivery; otherwise records 'not_configured' or 'failed'.
"""

from __future__ import annotations

from datetime import datetime, timezone
from email.message import EmailMessage
import json
import logging
import os
import smtplib
from typing import Any, Dict, Optional

import httpx
from sqlalchemy.orm import Session

from backend.models import CitizenComplaint, NotificationLog

logger = logging.getLogger("aquapilot.notifications")


class NotificationDispatcher:
    """Provider-agnostic citizen notification gateway."""

    def dispatch_event(
        self,
        db: Session,
        complaint: CitizenComplaint,
        event_name: str,
        summary_text: str,
        extra: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        smtp_host = (os.getenv("SMTP_HOST") or "").strip()
        smtp_port = int(os.getenv("SMTP_PORT", "587") or 587)
        smtp_user = (os.getenv("SMTP_USER") or "").strip()
        smtp_pass = (os.getenv("SMTP_PASSWORD") or "").strip()
        smtp_from = (os.getenv("SMTP_FROM") or smtp_user or "noreply@aquapilot.local").strip()
        sms_webhook = (os.getenv("SMS_WEBHOOK_URL") or "").strip()

        results = []
        payload = {
            "complaint_code": complaint.complaint_code,
            "event": event_name,
            "status": complaint.status,
            "message": summary_text,
            **(extra or {}),
        }

        if complaint.contact_email:
            if smtp_host and smtp_from:
                status_val = "failed"
                provider_msg = "SMTP delivery failed."
                try:
                    msg = EmailMessage()
                    msg["Subject"] = f"AquaPilot Water Update [{complaint.complaint_code}] - {event_name.replace('_', ' ').title()}"
                    msg["From"] = smtp_from
                    msg["To"] = complaint.contact_email
                    msg.set_content(summary_text)
                    with smtplib.SMTP(smtp_host, smtp_port, timeout=6) as server:
                        if smtp_user and smtp_pass:
                            server.starttls()
                            server.login(smtp_user, smtp_pass)
                        server.send_message(msg)
                    status_val = "sent"
                    provider_msg = f"SMTP confirmed acceptance by {smtp_host}"
                except Exception as exc:
                    status_val = "failed"
                    provider_msg = f"SMTP error: {str(exc)[:180]}"
            else:
                status_val = "not_configured"
                provider_msg = "Email provider (SMTP_HOST) not configured; recorded in local complaint tracker only."

            rec = NotificationLog(
                complaint_id=complaint.id,
                recipient=complaint.contact_email,
                channel="email",
                event_name=event_name,
                payload_json=json.dumps(payload),
                delivery_status=status_val,
                provider_message=provider_msg,
            )
            db.add(rec)
            results.append({"channel": "email", "delivery_status": status_val, "provider_message": provider_msg})

        if complaint.contact_phone:
            if sms_webhook:
                status_val = "failed"
                provider_msg = "SMS provider did not confirm delivery."
                try:
                    r = httpx.post(
                        sms_webhook,
                        json={
                            "to": complaint.contact_phone,
                            "text": f"[AquaPilot {complaint.complaint_code}] {summary_text}",
                        },
                        timeout=6.0,
                    )
                    if 200 <= r.status_code < 300:
                        status_val = "sent"
                        provider_msg = f"SMS gateway confirmed HTTP {r.status_code}"
                    else:
                        status_val = "failed"
                        provider_msg = f"SMS gateway returned HTTP {r.status_code}"
                except Exception as exc:
                    status_val = "failed"
                    provider_msg = f"SMS gateway error: {str(exc)[:180]}"
            else:
                status_val = "not_configured"
                provider_msg = "SMS provider (SMS_WEBHOOK_URL) not configured; recorded in local complaint tracker only."

            rec = NotificationLog(
                complaint_id=complaint.id,
                recipient=complaint.contact_phone,
                channel="sms",
                event_name=event_name,
                payload_json=json.dumps(payload),
                delivery_status=status_val,
                provider_message=provider_msg,
            )
            db.add(rec)
            results.append({"channel": "sms", "delivery_status": status_val, "provider_message": provider_msg})

        portal_rec = NotificationLog(
            complaint_id=complaint.id,
            recipient=complaint.complaint_code,
            channel="portal_tracker",
            event_name=event_name,
            payload_json=json.dumps(payload),
            delivery_status="recorded",
            provider_message="Visible on AquaPilot Citizen Connect tracking portal.",
        )
        db.add(portal_rec)
        results.append({"channel": "portal_tracker", "delivery_status": "recorded", "provider_message": "Available in Citizen Portal tracker."})
        return {
            "event": event_name,
            "external_delivery_confirmed": any(r["delivery_status"] == "sent" for r in results),
            "channels": results,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }


notification_dispatcher = NotificationDispatcher()
