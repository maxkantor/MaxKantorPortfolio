const crypto = require('crypto');
const { SESClient, SendEmailCommand } = require('@aws-sdk/client-ses');
const { SSMClient, GetParametersCommand } = require('@aws-sdk/client-ssm');
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient,
  PutCommand,
  ScanCommand,
  GetCommand,
  UpdateCommand,
} = require('@aws-sdk/lib-dynamodb');

const ses = new SESClient({});
const ssm = new SSMClient({});
const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const rateLimit = new Map();
const WINDOW_MS = 60 * 1000;
const MAX_REQUESTS = 8;
const CONFIG_TTL_MS = 60 * 1000;

let cachedConfig = null;
let cachedConfigAt = 0;

const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'https://maxkantorportfolio.com',
  'https://www.maxkantorportfolio.com',
];

const SSM_NAMES = {
  fromEmail: '/maxkantorportfolio/email/from',
  forwardTo: '/maxkantorportfolio/email/forward-to',
  sourceName: '/maxkantorportfolio/email/source-name',
  adminEmail: '/maxkantorportfolio/admin/email',
  adminPassword: '/maxkantorportfolio/admin/password',
  tokenSecret: '/maxkantorportfolio/admin/token-secret',
};

const isAmplifyPreviewOrigin = (origin) =>
  /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.amplifyapp\.com$/i.test(origin);

const parseOrigins = (raw) =>
  String(raw || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

const isAllowedOrigin = (origin, allowlist) => {
  if (!origin) return false;
  if (allowlist.includes(origin)) return true;
  return isAmplifyPreviewOrigin(origin);
};

const isValidEmail = (value) => /\S+@\S+\.\S+/.test(value);

const parseEmails = (raw) =>
  String(raw || '')
    .split(/[,\s;]+/)
    .map((value) => value.trim().toLowerCase())
    .filter((value) => isValidEmail(value));

const response = (statusCode, body, origin) => ({
  statusCode,
  headers: {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': origin || '',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  },
  body: JSON.stringify(body),
});

const getPath = (event) => {
  const raw = event.rawPath || event.requestContext?.http?.path || '/';
  return String(raw).replace(/\/+$/, '') || '/';
};

const getMethod = (event) =>
  String(event.requestContext?.http?.method || event.httpMethod || 'GET').toUpperCase();

const parseBody = (event) => {
  try {
    return JSON.parse(event.body || '{}');
  } catch {
    return null;
  }
};

const loadConfig = async () => {
  const now = Date.now();
  if (cachedConfig && now - cachedConfigAt < CONFIG_TTL_MS) {
    return cachedConfig;
  }

  const result = await ssm.send(
    new GetParametersCommand({
      Names: Object.values(SSM_NAMES),
      WithDecryption: true,
    })
  );

  const values = Object.fromEntries(
    (result.Parameters || []).map((param) => [param.Name, param.Value])
  );

  const fromEmail = String(
    values[SSM_NAMES.fromEmail] || process.env.SES_FROM_EMAIL || 'contact@maxkantorportfolio.com'
  ).trim();
  const forwardTo = parseEmails(
    values[SSM_NAMES.forwardTo] ||
      process.env.SES_TO_EMAIL ||
      'mykantor@bellsouth.net,maximkantor@gmail.com'
  );

  cachedConfig = {
    fromEmail,
    sourceName: String(
      values[SSM_NAMES.sourceName] || process.env.SES_SOURCE_NAME || 'Max Kantor'
    ).trim(),
    forwardTo,
    adminEmail: String(values[SSM_NAMES.adminEmail] || '').trim().toLowerCase(),
    adminPassword: String(values[SSM_NAMES.adminPassword] || ''),
    tokenSecret: String(values[SSM_NAMES.tokenSecret] || ''),
    tableName: process.env.MESSAGES_TABLE || 'maxkantorportfolio-contact',
  };
  cachedConfigAt = now;
  return cachedConfig;
};

const signToken = (secret, expiresAt) => {
  const payload = Buffer.from(JSON.stringify({ exp: expiresAt })).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
};

const verifyToken = (secret, token) => {
  if (!secret || !token || !token.includes('.')) return false;
  const [payload, signature] = token.split('.');
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return Number(data.exp) > Date.now();
  } catch {
    return false;
  }
};

const getBearer = (event) => {
  const header = event.headers?.authorization || event.headers?.Authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
};

const requireAdmin = (event, config, origin) => {
  if (!verifyToken(config.tokenSecret, getBearer(event))) {
    return response(401, { ok: false, error: 'Unauthorized.' }, origin);
  }
  return null;
};

const saveMessage = async (tableName, item) => {
  await dynamo.send(
    new PutCommand({
      TableName: tableName,
      Item: item,
    })
  );
};

const sendMail = async ({
  fromEmail,
  sourceName,
  toAddresses,
  subject,
  text,
  html,
  replyTo,
  bccAddresses = [],
}) => {
  const destination = {
    ToAddresses: toAddresses,
  };
  if (bccAddresses.length) {
    destination.BccAddresses = bccAddresses;
  }

  await ses.send(
    new SendEmailCommand({
      Source: `${sourceName} <${fromEmail}>`,
      Destination: destination,
      ReplyToAddresses: replyTo ? [replyTo] : undefined,
      Message: {
        Subject: { Data: subject, Charset: 'UTF-8' },
        Body: {
          Text: { Data: text, Charset: 'UTF-8' },
          ...(html ? { Html: { Data: html, Charset: 'UTF-8' } } : {}),
        },
      },
    })
  );
};

const handleContact = async (event, config, origin) => {
  const payload = parseBody(event);
  if (!payload) {
    return response(400, { ok: false, error: 'Invalid request body.' }, origin);
  }

  const name = String(payload.name || '').trim().slice(0, 100);
  const email = String(payload.email || '').trim().slice(0, 200);
  const message = String(payload.message || '').trim().slice(0, 3000);
  const subject = String(payload.subject || `Portfolio Contact from ${name}`).trim().slice(0, 200);

  if (name.length < 2) {
    return response(400, { ok: false, error: 'Name is required.' }, origin);
  }
  if (!isValidEmail(email)) {
    return response(400, { ok: false, error: 'Valid email is required.' }, origin);
  }
  if (message.length < 10) {
    return response(400, { ok: false, error: 'Message is too short.' }, origin);
  }
  if (!isValidEmail(config.fromEmail) || !config.forwardTo.length) {
    return response(500, { ok: false, error: 'Mail delivery is not configured.' }, origin);
  }

  const ip = (event.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  const now = Date.now();
  const recent = (rateLimit.get(ip) || []).filter((timestamp) => timestamp > now - WINDOW_MS);
  if (recent.length >= MAX_REQUESTS) {
    return response(429, { ok: false, error: 'Too many requests.' }, origin);
  }
  recent.push(now);
  rateLimit.set(ip, recent);

  const bodyText = `You have received a new message from your portfolio contact form.

Name: ${name}
Email: ${email}

Message:
${message}

---
Reply from the portfolio CRM at https://maxkantorportfolio.com/admin/login to answer as ${config.fromEmail}.`;

  const bodyHtml = `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"></head>
<body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background-color: #f4f4f4; border-radius: 10px; padding: 20px; margin-bottom: 20px;">
    <h2 style="color: #2c3e50; margin-top: 0;">New Portfolio Contact Message</h2>
    <p style="margin-bottom: 0;">A new message arrived from the portfolio contact form.</p>
  </div>
  <div style="background-color: #fff; border: 1px solid #e0e0e0; border-radius: 5px; padding: 20px; margin-bottom: 20px;">
    <p><strong>Name:</strong> ${name}</p>
    <p><strong>Email:</strong> <a href="mailto:${email}">${email}</a></p>
    <div style="margin-top: 20px; padding-top: 20px; border-top: 1px solid #e0e0e0;">
      <p><strong>Message:</strong></p>
      <p style="white-space: pre-wrap;">${message}</p>
    </div>
  </div>
  <p style="color: #888; font-size: 12px;">Reply from https://maxkantorportfolio.com/admin/login to answer as ${config.fromEmail}.</p>
</body>
</html>`;

  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();

  await saveMessage(config.tableName, {
    id,
    createdAt,
    direction: 'inbound',
    source: 'form',
    status: 'new',
    fromName: name,
    fromEmail: email,
    toEmail: config.fromEmail,
    replyTo: email,
    subject,
    textBody: message,
    htmlBody: '',
    threadId: email.toLowerCase(),
  });

  await sendMail({
    fromEmail: config.fromEmail,
    sourceName: config.sourceName,
    toAddresses: config.forwardTo,
    subject,
    text: bodyText,
    html: bodyHtml,
    replyTo: email,
  });

  console.info('Contact email sent', { name, email, ip, length: message.length });
  return response(200, { ok: true }, origin);
};

const handleLogin = async (event, config, origin) => {
  const payload = parseBody(event);
  if (!payload) {
    return response(400, { ok: false, error: 'Invalid request body.' }, origin);
  }
  const email = String(payload.email || '').trim().toLowerCase();
  const password = String(payload.password || '');
  if (!config.adminEmail || !config.adminPassword || !config.tokenSecret) {
    return response(500, { ok: false, error: 'Admin login is not configured.' }, origin);
  }

  const emailLeft = Buffer.from(email);
  const emailRight = Buffer.from(config.adminEmail);
  const passwordLeft = Buffer.from(password);
  const passwordRight = Buffer.from(config.adminPassword);
  const emailMatches =
    emailLeft.length === emailRight.length && crypto.timingSafeEqual(emailLeft, emailRight);
  const passwordMatches =
    passwordLeft.length === passwordRight.length &&
    crypto.timingSafeEqual(passwordLeft, passwordRight);
  if (!emailMatches || !passwordMatches) {
    return response(401, { ok: false, error: 'Invalid email or password.' }, origin);
  }

  const expiresAt = Date.now() + 12 * 60 * 60 * 1000;
  return response(
    200,
    { ok: true, token: signToken(config.tokenSecret, expiresAt), expiresAt },
    origin
  );
};

const handleList = async (config, origin) => {
  const result = await dynamo.send(
    new ScanCommand({
      TableName: config.tableName,
    })
  );
  const items = (result.Items || [])
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 200)
    .map((item) => ({
      id: item.id,
      createdAt: item.createdAt,
      direction: item.direction,
      source: item.source,
      status: item.status,
      fromName: item.fromName || '',
      fromEmail: item.fromEmail || '',
      toEmail: item.toEmail || '',
      subject: item.subject || '',
      preview: String(item.textBody || '').slice(0, 140),
    }));
  return response(200, { ok: true, items }, origin);
};

const loadAllMessages = async (tableName) => {
  const result = await dynamo.send(
    new ScanCommand({
      TableName: tableName,
    })
  );
  return (result.Items || []).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
};

const handleDashboard = async (config, origin) => {
  const items = await loadAllMessages(config.tableName);
  const contacts = new Map();

  for (const item of items) {
    const key = String(item.threadId || item.fromEmail || item.toEmail || item.id).toLowerCase();
    if (!contacts.has(key)) {
      contacts.set(key, {
        id: key,
        email: item.direction === 'outbound' ? item.toEmail : item.fromEmail,
        name: item.direction === 'outbound' ? '' : item.fromName || '',
        lastSubject: item.subject || '',
        lastAt: item.createdAt,
        lastPreview: String(item.textBody || '').slice(0, 140),
        unread: 0,
        messageCount: 0,
        status: item.status || 'new',
      });
    }
    const contact = contacts.get(key);
    contact.messageCount += 1;
    if (!contact.name && item.direction !== 'outbound' && item.fromName) {
      contact.name = item.fromName;
    }
    if (!contact.email) {
      contact.email = item.direction === 'outbound' ? item.toEmail : item.fromEmail;
    }
    if (item.direction !== 'outbound' && item.status === 'new') contact.unread += 1;
  }

  const contactList = Array.from(contacts.values()).sort((a, b) =>
    String(b.lastAt).localeCompare(String(a.lastAt))
  );
  return response(
    200,
    {
      ok: true,
      metrics: {
        contacts: contactList.length,
        unread: contactList.reduce((sum, contact) => sum + contact.unread, 0),
        inbound: items.filter((item) => item.direction !== 'outbound').length,
        outbound: items.filter((item) => item.direction === 'outbound').length,
        form: items.filter((item) => item.source === 'form').length,
      },
      contacts: contactList,
      activity: items.slice(0, 100).map((item) => ({
        id: item.id,
        createdAt: item.createdAt,
        direction: item.direction,
        source: item.source,
        status: item.status,
        fromEmail: item.fromEmail || '',
        toEmail: item.toEmail || '',
        subject: item.subject || '',
        preview: String(item.textBody || '').slice(0, 140),
        threadId: item.threadId || '',
      })),
    },
    origin
  );
};

const handleContactThread = async (event, config, origin) => {
  const threadId = String(event.queryStringParameters?.id || '').trim().toLowerCase();
  if (!threadId) {
    return response(400, { ok: false, error: 'Contact id is required.' }, origin);
  }
  const items = (await loadAllMessages(config.tableName))
    .filter((item) => String(item.threadId || '').toLowerCase() === threadId)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));

  if (!items.length) {
    return response(404, { ok: false, error: 'Contact not found.' }, origin);
  }

  await Promise.all(
    items
      .filter((item) => item.direction !== 'outbound' && item.status === 'new')
      .map((item) =>
        dynamo.send(
          new UpdateCommand({
            TableName: config.tableName,
            Key: { id: item.id },
            UpdateExpression: 'SET #status = :status',
            ExpressionAttributeNames: { '#status': 'status' },
            ExpressionAttributeValues: { ':status': 'read' },
          })
        )
      )
  );

  const thread = items.map((item) =>
    item.direction !== 'outbound' && item.status === 'new' ? { ...item, status: 'read' } : item
  );

  return response(200, { ok: true, threadId, items: thread }, origin);
};

const handleGet = async (event, config, origin) => {
  const id = String(event.queryStringParameters?.id || '').trim();
  if (!id) {
    return response(400, { ok: false, error: 'Message id is required.' }, origin);
  }
  const result = await dynamo.send(
    new GetCommand({
      TableName: config.tableName,
      Key: { id },
    })
  );
  if (!result.Item) {
    return response(404, { ok: false, error: 'Message not found.' }, origin);
  }
  if (result.Item.status === 'new') {
    await dynamo.send(
      new UpdateCommand({
        TableName: config.tableName,
        Key: { id },
        UpdateExpression: 'SET #status = :status',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':status': 'read' },
      })
    );
    result.Item.status = 'read';
  }
  return response(200, { ok: true, item: result.Item }, origin);
};

const handleReply = async (event, config, origin) => {
  const payload = parseBody(event);
  if (!payload) {
    return response(400, { ok: false, error: 'Invalid request body.' }, origin);
  }
  const id = String(payload.id || '').trim();
  const body = String(payload.body || '').trim().slice(0, 8000);
  if (!id || body.length < 2) {
    return response(400, { ok: false, error: 'Reply body is required.' }, origin);
  }

  const result = await dynamo.send(
    new GetCommand({
      TableName: config.tableName,
      Key: { id },
    })
  );
  const original = result.Item;
  if (!original) {
    return response(404, { ok: false, error: 'Message not found.' }, origin);
  }

  const toEmail = String(original.replyTo || original.fromEmail || '').trim();
  if (!isValidEmail(toEmail)) {
    return response(400, { ok: false, error: 'Original sender email is invalid.' }, origin);
  }

  const subject = String(original.subject || '').startsWith('Re:')
    ? original.subject
    : `Re: ${original.subject || 'Portfolio message'}`;

  await sendMail({
    fromEmail: config.fromEmail,
    sourceName: config.sourceName,
    toAddresses: [toEmail],
    bccAddresses: config.forwardTo.filter((email) => email !== toEmail.toLowerCase()),
    subject,
    text: body,
    replyTo: config.fromEmail,
  });

  const replyId = crypto.randomUUID();
  await saveMessage(config.tableName, {
    id: replyId,
    createdAt: new Date().toISOString(),
    direction: 'outbound',
    source: 'admin-reply',
    status: 'sent',
    fromName: config.sourceName,
    fromEmail: config.fromEmail,
    toEmail,
    replyTo: config.fromEmail,
    subject,
    textBody: body,
    htmlBody: '',
    threadId: original.threadId || toEmail.toLowerCase(),
    inReplyTo: original.id,
  });

  await dynamo.send(
    new UpdateCommand({
      TableName: config.tableName,
      Key: { id },
      UpdateExpression: 'SET #status = :status',
      ExpressionAttributeNames: { '#status': 'status' },
      ExpressionAttributeValues: { ':status': 'replied' },
    })
  );

  return response(200, { ok: true, id: replyId }, origin);
};

const handleSend = async (event, config, origin) => {
  const payload = parseBody(event);
  if (!payload) {
    return response(400, { ok: false, error: 'Invalid request body.' }, origin);
  }
  const toEmail = String(payload.to || '').trim();
  const subject = String(payload.subject || '').trim().slice(0, 200);
  const body = String(payload.body || '').trim().slice(0, 8000);
  if (!isValidEmail(toEmail) || !subject || body.length < 2) {
    return response(400, { ok: false, error: 'To, subject, and message are required.' }, origin);
  }

  await sendMail({
    fromEmail: config.fromEmail,
    sourceName: config.sourceName,
    toAddresses: [toEmail],
    bccAddresses: config.forwardTo.filter((email) => email !== toEmail.toLowerCase()),
    subject,
    text: body,
    replyTo: config.fromEmail,
  });

  const id = crypto.randomUUID();
  await saveMessage(config.tableName, {
    id,
    createdAt: new Date().toISOString(),
    direction: 'outbound',
    source: 'admin-send',
    status: 'sent',
    fromName: config.sourceName,
    fromEmail: config.fromEmail,
    toEmail,
    replyTo: config.fromEmail,
    subject,
    textBody: body,
    htmlBody: '',
    threadId: toEmail.toLowerCase(),
  });

  return response(200, { ok: true, id }, origin);
};

exports.handler = async (event) => {
  const originHeader = event.headers?.origin || event.headers?.Origin || '';
  const allowedOrigins = Array.from(
    new Set([...DEFAULT_ALLOWED_ORIGINS, ...parseOrigins(process.env.ALLOWED_ORIGINS)])
  );
  const allowOrigin = isAllowedOrigin(originHeader, allowedOrigins) ? originHeader : '';
  const method = getMethod(event);
  const path = getPath(event);

  if (method === 'OPTIONS') {
    return response(204, {}, allowOrigin);
  }
  if (!allowOrigin) {
    return response(403, { ok: false, error: 'Origin not allowed.' }, allowOrigin);
  }

  try {
    const config = await loadConfig();

    if (method === 'POST' && path === '/contact') {
      return await handleContact(event, config, allowOrigin);
    }
    if (method === 'POST' && path === '/admin/login') {
      return await handleLogin(event, config, allowOrigin);
    }

    const unauthorized = requireAdmin(event, config, allowOrigin);
    if (unauthorized && path.startsWith('/admin/')) {
      return unauthorized;
    }

    if (method === 'GET' && path === '/admin/dashboard') {
      return await handleDashboard(config, allowOrigin);
    }
    if (method === 'GET' && path === '/admin/contact') {
      return await handleContactThread(event, config, allowOrigin);
    }
    if (method === 'GET' && path === '/admin/messages') {
      return await handleList(config, allowOrigin);
    }
    if (method === 'GET' && path === '/admin/message') {
      return await handleGet(event, config, allowOrigin);
    }
    if (method === 'POST' && path === '/admin/reply') {
      return await handleReply(event, config, allowOrigin);
    }
    if (method === 'POST' && path === '/admin/send') {
      return await handleSend(event, config, allowOrigin);
    }

    return response(404, { ok: false, error: 'Not found.' }, allowOrigin);
  } catch (error) {
    console.error('Contact handler failed', { path, method, error: error?.message });
    return response(500, { ok: false, error: 'Request failed.' }, allowOrigin);
  }
};
