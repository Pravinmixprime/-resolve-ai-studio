// Resolve — optional email sending.
//
// Team invites and share links work with ZERO setup — every endpoint that
// uses this always also returns a plain link the user can copy and send
// however they like (WhatsApp, their own email client, Slack). This module
// is purely an upgrade: if real SMTP credentials are set in server/.env,
// invites and shares also go out as an actual email automatically. If not,
// sendMail() below just does nothing and the copy-link path is all there is
// — nothing ever breaks for lack of email configured.

const SMTP_HOST = process.env.SMTP_HOST || '';
const SMTP_PORT = process.env.SMTP_PORT || '587';
const SMTP_USER = process.env.SMTP_USER || '';
const SMTP_PASS = process.env.SMTP_PASS || '';
const SMTP_FROM = process.env.SMTP_FROM || SMTP_USER;

const isConfigured = Boolean(SMTP_HOST && SMTP_USER && SMTP_PASS);

let transporter = null;
function getTransporter(){
  if (transporter) return transporter;
  // Lazily require nodemailer so a machine without it installed doesn't
  // crash the whole server on startup — only matters if someone deletes it
  // from node_modules; `npm install` always brings it in as usual.
  const nodemailer = require('nodemailer');
  transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: Number(SMTP_PORT),
    secure: Number(SMTP_PORT) === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  });
  return transporter;
}

async function sendMail({ to, subject, text, html }){
  if (!isConfigured) return { sent: false, reason: 'SMTP not configured' };
  try {
    await getTransporter().sendMail({ from: SMTP_FROM, to, subject, text, html });
    return { sent: true };
  } catch (err) {
    console.error('Email send failed:', err.message);
    return { sent: false, reason: err.message };
  }
}

module.exports = { sendMail, isConfigured };
