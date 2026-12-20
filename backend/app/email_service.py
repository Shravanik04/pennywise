import smtplib
from email.message import EmailMessage

from app.config import get_settings


def send_email(recipient: str, subject: str, body: str) -> None:
    settings = get_settings()
    if not settings.email_configured:
        raise RuntimeError("Email delivery is unavailable until SMTP_HOST and SMTP_FROM are configured.")
    message = EmailMessage()
    message["From"] = settings.smtp_from
    message["To"] = recipient
    message["Subject"] = subject
    message.set_content(body)
    with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=15) as smtp:
        if settings.smtp_use_tls:
            smtp.starttls()
        if settings.smtp_username:
            smtp.login(settings.smtp_username, settings.smtp_password)
        smtp.send_message(message)
