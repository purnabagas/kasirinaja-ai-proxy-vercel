// Tes lokal proxy AI Vercel — TANPA memanggil Cloudflare/Gemini sungguhan.
// Jalankan:  node test/local-test.mjs   (atau: npm test)
//
// Yang diuji (fetch ke Cloudflare di-mock — tidak ada biaya / kuota):
//  1. GET -> 405 method_not_allowed
//  2. OPTIONS -> 204 (preflight CORS)
//  3. POST path tidak dikenal -> 404 not_found
//  4. POST /sales-analysis tanpa kredensial Cloudflare -> 503 not_configured
//  5. POST /sales-analysis JSON rusak -> 400 bad_request
//  6. POST /sales-analysis (kredensial dummy + mock Cloudflare) -> 200
//  7. Batas harian: DAILY_ANALYSIS_LIMIT=1 -> panggilan ke-1 lolos (200),
//     panggilan ke-2 ditolak 429 daily_limit (tanpa memanggil AI)
//  8. POST /product-complete tanpa nama -> 400 bad_request
//  9. Cloudflare gagal (500) -> fallback Gemini -> 200
// 10. Cloudflare gagal (500) + tanpa kunci Gemini -> 502 ai_failed

'use strict';

import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const handler = require('../api/index.js');

let passed = 0;
let failed = 0;

function mockRes() {
  const res = {
    statusCode: 0,
    headers: {},
    body: '',
    headersSent: false,
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers || {};
      this.headersSent = true;
    },
    end(payload) {
      if (payload !== undefined) this.body += payload;
      this.headersSent = true;
    },
  };
  return res;
}

function mockReq({ method = 'POST', url = '/', body = '', headers = {} }) {
  return { method, url, headers, body };
}

function parseBody(res) {
  try {
    return JSON.parse(res.body);
  } catch {
    return null;
  }
}

function check(name, condition, extra = '') {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name} ${extra}`);
  }
}

function setCfCreds() {
  process.env.CLOUDFLARE_ACCOUNT_ID = 'dummy-acct-untuk-tes';
  process.env.CLOUDFLARE_API_TOKEN = 'dummy-token-untuk-tes';
}

function clearCfCreds() {
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_API_TOKEN;
}

// Mock fetch Cloudflare: kembalikan jawaban analisis yang valid.
// Menolak bila ada panggilan ke Gemini (tes ini tidak boleh memakainya).
function mockCloudflareText(answerObj) {
  return async (url) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      throw new Error('Tes ini tidak boleh memanggil Gemini: ' + url);
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        result: { response: JSON.stringify(answerObj) },
      }),
    };
  };
}

// Mock fetch Gemini (hanya untuk tes fallback).
function mockGeminiText(answerObj) {
  return async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [
        {
          content: {
            parts: [{ text: JSON.stringify(answerObj) }],
          },
        },
      ],
    }),
  });
}

async function main() {
  console.log('Tes lokal proxy AI Vercel (tanpa Cloudflare/Gemini sungguhan)');
  const originalFetch = global.fetch;
  const originalKey = process.env.GEMINI_API_KEY;
  const originalAcct = process.env.CLOUDFLARE_ACCOUNT_ID;
  const originalToken = process.env.CLOUDFLARE_API_TOKEN;
  const originalLimit = process.env.DAILY_ANALYSIS_LIMIT;

  // 1. GET -> 405
  {
    const res = mockRes();
    await handler(mockReq({ method: 'GET', url: '/sales-analysis' }), res);
    const data = parseBody(res);
    check('GET -> 405 method_not_allowed', res.statusCode === 405 && data && data.error === 'method_not_allowed', `(${res.statusCode})`);
  }

  // 2. OPTIONS -> 204
  {
    const res = mockRes();
    await handler(mockReq({ method: 'OPTIONS', url: '/sales-analysis' }), res);
    check('OPTIONS -> 204 + CORS', res.statusCode === 204 && res.headers['Access-Control-Allow-Origin'] === '*', `(${res.statusCode})`);
  }

  // 3. Path tidak dikenal -> 404
  {
    setCfCreds();
    const res = mockRes();
    await handler(mockReq({ url: '/api/index?endpoint=tidak-ada', body: '{}' }), res);
    const data = parseBody(res);
    check('POST path tidak dikenal -> 404 not_found', res.statusCode === 404 && data && data.error === 'not_found', `(${res.statusCode})`);
  }

  // 4. Tanpa kredensial Cloudflare -> 503 not_configured
  {
    clearCfCreds();
    const res = mockRes();
    await handler(
      mockReq({ url: '/api/index?endpoint=sales-analysis', body: JSON.stringify({ storeId: 'default', period: '7d' }) }),
      res
    );
    const data = parseBody(res);
    check(
      'Tanpa kredensial Cloudflare -> 503 not_configured',
      res.statusCode === 503 && data && data.error === 'not_configured',
      `(${res.statusCode} ${res.body})`
    );
  }

  // 5. JSON rusak -> 400
  {
    setCfCreds();
    const res = mockRes();
    await handler(
      mockReq({ url: '/api/index?endpoint=sales-analysis', body: '{bukan json' }),
      res
    );
    const data = parseBody(res);
    check('JSON rusak -> 400 bad_request', res.statusCode === 400 && data && data.error === 'bad_request', `(${res.statusCode})`);
  }

  // 6. Analisis OK dengan mock Cloudflare -> 200
  {
    global.fetch = mockCloudflareText({
      summary: 'Penjualan minggu ini naik.',
      findings: ['Mie Pangsit Jumbo paling laris.'],
      suggestions: ['Tambah stok Bakso.'],
      stockAlerts: [{ name: 'Bakso Sapi', daysLeft: 2 }],
    });
    const res = mockRes();
    await handler(
      mockReq({
        url: '/sales-analysis',
        body: JSON.stringify({ storeId: 'toko-tes-6', period: '7d', transactionCount: 10 }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'sales-analysis mock Cloudflare -> 200 + summary',
      res.statusCode === 200 && data && data.summary === 'Penjualan minggu ini naik.',
      `(${res.statusCode} ${res.body.slice(0, 120)})`
    );
  }

  // 7. Batas harian: limit 1 -> panggilan ke-2 = 429
  {
    process.env.DAILY_ANALYSIS_LIMIT = '1';
    global.fetch = mockCloudflareText({
      summary: 'OK',
      findings: [],
      suggestions: [],
      stockAlerts: [],
    });
    const storeBody = JSON.stringify({ storeId: 'toko-limit-7', period: '7d' });
    const res1 = mockRes();
    await handler(mockReq({ url: '/sales-analysis', body: storeBody }), res1);
    const res2 = mockRes();
    await handler(mockReq({ url: '/sales-analysis', body: storeBody }), res2);
    const data2 = parseBody(res2);
    check('Batas harian 1: panggilan ke-1 -> 200', res1.statusCode === 200, `(${res1.statusCode})`);
    check(
      'Batas harian 1: panggilan ke-2 -> 429 daily_limit',
      res2.statusCode === 429 && data2 && data2.error === 'daily_limit',
      `(${res2.statusCode} ${res2.body})`
    );
  }

  // 8. product-complete tanpa nama -> 400 (validasi sebelum AI)
  {
    delete process.env.DAILY_ANALYSIS_LIMIT;
    let aiCalled = false;
    global.fetch = async () => {
      aiCalled = true;
      return { ok: true, status: 200, json: async () => ({ success: true, result: { response: '{}' } }) };
    };
    const res = mockRes();
    await handler(
      mockReq({ url: '/product-complete', body: JSON.stringify({ categories: ['Makanan'] }) }),
      res
    );
    const data = parseBody(res);
    check(
      'product-complete tanpa nama -> 400 bad_request (AI tidak dipanggil)',
      res.statusCode === 400 && data && data.error === 'bad_request' && !aiCalled,
      `(${res.statusCode})`
    );
  }

  // 9. Cloudflare gagal (500) -> fallback Gemini -> 200
  {
    process.env.GEMINI_API_KEY = 'dummy-key-untuk-tes';
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ success: false, errors: [{ message: 'CF down' }] }),
        };
      }
      if (u.includes('generativelanguage.googleapis.com')) {
        return mockGeminiText({
          summary: 'Fallback OK.',
          findings: [],
          suggestions: [],
          stockAlerts: [],
        })();
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({ url: '/sales-analysis', body: JSON.stringify({ storeId: 'toko-fallback-9', period: '7d' }) }),
      res
    );
    const data = parseBody(res);
    check(
      'CF gagal -> fallback Gemini -> 200 + summary',
      res.statusCode === 200 && data && data.summary === 'Fallback OK.',
      `(${res.statusCode} ${res.body.slice(0, 120)})`
    );
  }

  // 10. Cloudflare gagal (500) + tanpa kunci Gemini -> 502 ai_failed
  {
    delete process.env.GEMINI_API_KEY;
    global.fetch = async (url) => {
      if (String(url).includes('api.cloudflare.com')) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ success: false, errors: [{ message: 'CF down' }] }),
        };
      }
      throw new Error('Tidak boleh ada panggilan lain: ' + url);
    };
    const res = mockRes();
    await handler(
      mockReq({ url: '/sales-analysis', body: JSON.stringify({ storeId: 'toko-nofallback-10', period: '7d' }) }),
      res
    );
    const data = parseBody(res);
    check(
      'CF gagal + tanpa kunci Gemini -> 502 ai_failed',
      res.statusCode === 502 && data && data.error === 'ai_failed',
      `(${res.statusCode} ${res.body})`
    );
  }

  global.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = originalKey;
  if (originalAcct === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
  else process.env.CLOUDFLARE_ACCOUNT_ID = originalAcct;
  if (originalToken === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
  else process.env.CLOUDFLARE_API_TOKEN = originalToken;
  if (originalLimit === undefined) delete process.env.DAILY_ANALYSIS_LIMIT;
  else process.env.DAILY_ANALYSIS_LIMIT = originalLimit;

  console.log(`\nHasil: ${passed} lolos, ${failed} gagal.`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Tes gagal total:', err);
  process.exit(1);
});
