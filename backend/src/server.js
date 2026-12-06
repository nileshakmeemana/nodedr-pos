const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const compression = require('compression');
const rateLimit = require('express-rate-limit');

const authRoutes = require('./routes/auth');
const settingsRoutes = require('./routes/settings');
const productRoutes = require('./routes/products');
const customerRoutes = require('./routes/customers');
const invoiceRoutes = require('./routes/invoices');
const returnRoutes = require('./routes/returns');
const printRoutes = require('./routes/print');
const mastersRoutes = require('./routes/masters');
const updateRoutes = require('./routes/update');
const warrantyRoutes = require('./routes/warranty');
const signatureRoutes = require('./routes/signatures');
const publicRoutes = require('./routes/public');
const shiftRoutes = require('./routes/shifts');
const paymentRoutes = require('./routes/payments');
const reportRoutes = require('./routes/reports');
const hubRoutes = require('./routes/hub');
const { startSync } = require('./lib/sync');
const displayRoutes = require('./routes/display');
const announcementRoutes = require('./routes/announcements');
const purchasingRoutes = require('./routes/purchasing');
const emailReportRoutes = require('./routes/emailReports');
const { startScheduler } = require('./lib/scheduler');
const { startSubmitter } = require('./lib/verifactu/service');
const verifactuRoutes = require('./routes/verifactu');
const deviceRoutes = require('./routes/devices');

const app = express();
const PORT = process.env.PORT || 4000;
const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || 'http://localhost:1994';

// Behind the Next.js proxy we see its address; trust one hop so rate-limit
// and IP logging use the real client where a forwarded header is present.
// Next.js passes a client-supplied X-Forwarded-For through unchanged, so with
// no proxy in front the address is whatever the caller claims; behind Caddy
// (which overwrites an untrusted header) it is the real client. Per-address
// limits are therefore best effort. Only raise TRUST_PROXY_HOPS if every extra
// hop is a proxy of yours that overwrites the header.
const proxyHops = Number(process.env.TRUST_PROXY_HOPS ?? 1);
app.set('trust proxy', Number.isInteger(proxyHops) && proxyHops >= 0 ? proxyHops : 1);

app.use(helmet({ contentSecurityPolicy: false })); // CSP is served by the Next.js frontend
app.use(compression()); // JSON/CSV shrink ~80%; PDFs are already compressed and skipped by the filter
app.use(cors({ origin: FRONTEND_ORIGIN, credentials: true }));
app.use(cookieParser());
app.use(express.json({ limit: '1mb' }));

// Defense-in-depth: cap overall request volume per IP. Best effort only — the
// address is as honest as the proxy in front (see TRUST_PROXY_HOPS), so the
// login also has a per-account limit.
app.use(
  rateLimit({
    windowMs: 60 * 1000,
    limit: 300,
    standardHeaders: true,
    legacyHeaders: false,
  })
);

// /api responses are dynamic and often auth-sensitive; without Cache-Control a
// browser may reuse an ETag-only response with no round-trip.
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

app.get('/api/health', (req, res) => res.json({ status: 'ok', version: require('../package.json').version }));

app.use('/api/auth', authRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/update', updateRoutes);
app.use('/api/products', productRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/invoices', invoiceRoutes);
app.use('/api/returns', returnRoutes);
app.use('/api/print', printRoutes);
app.use('/api/masters', mastersRoutes);
app.use('/api/warranty', warrantyRoutes);
app.use('/api/signatures', signatureRoutes);
app.use('/api/public', publicRoutes);
app.use('/api/shifts', shiftRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/email-reports', emailReportRoutes);
app.use('/api/purchasing', purchasingRoutes);
app.use('/api/hub', hubRoutes.ingest);
app.use('/api/hub', hubRoutes.views);
app.use('/api/sync', hubRoutes.cfg);
app.use('/api/announcements', announcementRoutes);
app.use('/api/display', displayRoutes);
app.use('/api/verifactu', verifactuRoutes);
app.use('/api/devices', deviceRoutes);

// Online orders, store connectors (Shopify/WooCommerce), the External API,
// API keys, outbound stock webhooks and MCP were removed in Storely POS.

app.use((req, res) => res.status(404).json({ error: 'Not found' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

// HOST: the Windows desktop build binds the API to 127.0.0.1 so only the
// local Next.js server (which proxies /api) can reach it. Unset = all interfaces.
app.listen(PORT, process.env.HOST || undefined, () => {
  console.log(`Storely POS backend listening on port ${PORT}`);
  startScheduler();
  startSubmitter();
  startSync();
});
