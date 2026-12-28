import nodemailer from 'nodemailer';

function cleanEnv(val) {
  return String(val || '').trim().replace(/^["']|["']$/g, '');
}

export function isMailerConfigured() {
  const brevoKey = cleanEnv(process.env.BREVO_API_KEY);
  const resendKey = cleanEnv(process.env.RESEND_API_KEY);
  const smtpUser = cleanEnv(process.env.SMTP_USER);
  const smtpPass = cleanEnv(process.env.SMTP_PASS);
  return Boolean(brevoKey || resendKey || (smtpUser && smtpPass));
}

function buildOtpEmailContent({ name, otp, purpose }) {
  const displayName = name || 'Music Lover';
  const actionTitle =
    purpose === 'reset'
      ? 'Reset your AUREX password'
      : purpose === 'login'
        ? 'Sign in to AUREX'
        : 'Verify your email for AUREX';

  const subject = `AUREX Verification Code: ${otp}`;
  const text = [
    `Hi ${displayName},`,
    '',
    `${actionTitle}`,
    `Your 6-digit verification OTP code is: ${otp}`,
    '',
    'This code will expire in 10 minutes. If you did not request this code, please ignore this email.',
    '',
    'AUREX — Sound. Redefined.'
  ].join('\n');

  const html = `
  <div style="background:#050608;padding:32px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#ffffff;">
    <div style="max-width:480px;margin:0 auto;background:#101116;border:1px solid rgba(255,159,0,0.35);border-radius:18px;padding:28px 24px;">
      <div style="text-align:center;margin-bottom:20px;">
        <div style="display:inline-block;letter-spacing:4px;font-size:20px;font-weight:800;color:#ffffff;">A U R E X</div>
        <div style="font-size:10px;letter-spacing:2.5px;color:#ff9f00;font-weight:700;margin-top:4px;">SOUND. REDEFINED.</div>
      </div>
      <h2 style="font-size:19px;margin:0 0 10px 0;color:#ffffff;text-align:center;">${actionTitle}</h2>
      <p style="font-size:14px;line-height:1.6;color:#b8bac2;margin:0 0 22px 0;text-align:center;">
        Hi <strong style="color:#ffffff;">${displayName.replace(/</g, '&lt;')}</strong>, enter this verification code inside AUREX:
      </p>
      <div style="background:#07080b;border:1px solid rgba(255,159,0,0.55);border-radius:12px;padding:18px 12px;text-align:center;margin-bottom:20px;">
        <span style="font-size:32px;font-weight:800;letter-spacing:8px;color:#ff9f00;font-family:monospace;">${otp}</span>
      </div>
      <p style="font-size:12px;line-height:1.5;color:#7f828d;margin:0;text-align:center;">
        Valid for <strong>10 minutes</strong>. Never share this OTP with anyone.
      </p>
    </div>
  </div>`;

  return { subject, text, html };
}

export async function sendOtpEmail({ to, name, otp, purpose }) {
  const { subject, text, html } = buildOtpEmailContent({ name, otp, purpose });

  const brevoKey = cleanEnv(process.env.BREVO_API_KEY);
  const resendKey = cleanEnv(process.env.RESEND_API_KEY);
  const smtpUser = cleanEnv(process.env.SMTP_USER);
  const smtpPass = cleanEnv(process.env.SMTP_PASS);
  const smtpHost = cleanEnv(process.env.SMTP_HOST) || 'smtp.gmail.com';
  const smtpPort = Number(cleanEnv(process.env.SMTP_PORT) || 465);
  const senderEmail = cleanEnv(process.env.BREVO_SENDER_EMAIL) || smtpUser;
  const fromAddr = cleanEnv(process.env.SMTP_FROM) || (senderEmail ? `AUREX Music <${senderEmail}>` : 'AUREX Music <onboarding@resend.dev>');

  if (brevoKey) {
    if (!senderEmail) {
      throw new Error('BREVO_SENDER_EMAIL (or SMTP_FROM) is required for Brevo API delivery.');
    }
    const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': brevoKey,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        sender: { name: 'AUREX Music', email: senderEmail },
        to: [{ email: to, name: name || 'Music Lover' }],
        subject,
        textContent: text,
        htmlContent: html
      })
    });
    if (!resp.ok) {
      const errBody = await resp.text();
      throw new Error(`Brevo delivery failed (${resp.status}): ${errBody}`);
    }
    return { provider: 'brevo' };
  }

  if (smtpUser && smtpPass) {
    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpPort === 465,
      requireTLS: smtpPort === 587,
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 10000,
      auth: {
        user: smtpUser,
        pass: smtpPass
      }
    });

    await transporter.sendMail({
      from: fromAddr,
      to,
      subject,
      text,
      html
    });
    return { provider: 'smtp' };
  }

  if (resendKey) {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: fromAddr,
        to: [to],
        subject,
        text,
        html
      })
    });
    if (!resp.ok) {
      const errBody = await resp.text();
      throw new Error(`Email delivery failed (${resp.status}): ${errBody}`);
    }
    return { provider: 'resend' };
  }

  const err = new Error('Real email sender (BREVO_API_KEY, SMTP_USER + SMTP_PASS, or RESEND_API_KEY) is not configured on the server.');
  err.code = 'MAILER_NOT_CONFIGURED';
  throw err;
}
