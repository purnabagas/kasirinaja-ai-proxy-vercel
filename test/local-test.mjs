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
// 11. Cloudflare menjawab gaya OpenAI (Gemma 4: choices[0].message.content)
//     -> 200 (proxy harus membaca bentuk ini, bukan hanya result.response)
// 12. Groq visi: menu-import dengan GROQ_API_KEY -> 200 via Groq,
//     Cloudflare TIDAK dipanggil
// 13. Groq gagal (500) -> fallback Cloudflare -> 200
// 14. Tanpa GROQ_API_KEY -> langsung Cloudflare (Groq tidak dipanggil)
// 15. Groq jawaban kosong -> fallback Cloudflare -> 200
// 16. receipt-expense via Groq -> 200 (Cloudflare tidak dipanggil)
// 17. Groq timeout (AbortError) -> fallback Cloudflare -> 200
// 18. NVIDIA visi: menu-import dengan NVIDIA_API_KEY (tanpa
//     GROQ_API_KEY) -> 200 via NVIDIA (Llama 4 Scout), Groq +
//     Cloudflare TIDAK dipanggil
// 19. NVIDIA gagal (500) -> fallback Cloudflare -> 200
// 20. NVIDIA 429 (limit menit habis) -> fallback Cloudflare -> 200
// 21. Tanpa NVIDIA_API_KEY + tanpa GROQ_API_KEY -> langsung Cloudflare
//     (NVIDIA tidak dipanggil)
// 22. Groq gagal (500) -> NVIDIA sukses -> 200 (Cloudflare TIDAK dipanggil)
// 23. NVIDIA timeout (AbortError) -> fallback Cloudflare -> 200
// 24. Diagnostik visi: NVIDIA 401 -> Cloudflare timeout -> 504
//     ai_timeout + field `detail` "groq: skipped (no key); nvidia:
//     401; cloudflare: timeout 10s", message tetap ramah, tanpa key
//     di respons.
// 25. Diagnostik visi: NVIDIA 401 -> Cloudflare 500 -> 502 ai_failed
//     + field `detail` "groq: skipped (no key); nvidia: 401;
//     cloudflare: 500".
// 26. Diagnostik visi: Groq 401 -> NVIDIA 400 -> Cloudflare 403 ->
//     502 ai_failed + field `detail` "groq: 401; nvidia: 400;
//     cloudflare: 403" (401/400 bukan terminal di jalur awal).
// 27. NVIDIA model cadangan: Scout 404 (model pensiun) -> Nemotron
//     3.5 Super VL sukses -> 200 via NVIDIA, Cloudflare TIDAK dipanggil
// 28. NVIDIA 402 (pelajaran SambaNova: 402 bukan terminal) ->
//     fallback Cloudflare -> 200
// 29. Diagnostik visi: tanpa key Groq + tanpa key NVIDIA ->
//     Cloudflare 500 -> 502 ai_failed + field `detail` "groq: skipped
//     (no key); nvidia: skipped (no key); cloudflare: 500"
// 30. NVIDIA jawaban kosong -> fallback Cloudflare -> 200
// 31. NVIDIA receipt-expense -> 200 via NVIDIA, Cloudflare tidak dipanggil
// 32. TEKS via NVIDIA sukses: sales-analysis -> 200 via NVIDIA
//     (Llama 4 Scout), Cloudflare + Gemini TIDAK dipanggil
// 33. NVIDIA teks 429 -> fallback Cloudflare -> 200
// 34. NVIDIA teks 500 -> fallback Cloudflare -> 200
// 35. NVIDIA teks timeout (AbortError) -> fallback Cloudflare -> 200
// 36. NVIDIA teks jawaban kosong -> fallback Cloudflare -> 200
// 37. Tanpa NVIDIA_API_KEY -> teks langsung Cloudflare (NVIDIA
//     tidak dipanggil)
// 38. NVIDIA teks model cadangan: Scout 404 -> Nemotron sukses ->
//     200 via NVIDIA, Cloudflare TIDAK dipanggil
// 39. Diagnostik teks: NVIDIA 401 -> Cloudflare timeout -> Gemini
//     timeout -> 504 ai_timeout + field `detail` rantai teks,
//     tanpa key di respons
// 40. Diagnostik teks: NVIDIA 401 -> Cloudflare 500 -> Gemini 429
//     -> 502 ai_failed + field `detail` rantai teks
// 41. Diagnostik teks: tanpa key NVIDIA + Gemini -> Cloudflare 500
//     -> 502 ai_failed + field `detail` "skipped (no key)"
// 42. product-complete: teks via NVIDIA + gambar via Cloudflare
//     FLUX -> 200 (gambar tetap Cloudflare)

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

// Foto PNG 1x1 piksel (data URL) — cukup untuk parseImageDataUrl;
// isi gambar tidak dibaca model sungguhan karena fetch di-mock.
const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// Ambil field `model` dari body JSON panggilan fetch (untuk tes yang
// membedakan model NVIDIA utama vs cadangan). '' bila tidak ada.
function requestModel(init) {
  try {
    return JSON.parse(init.body).model || '';
  } catch {
    return '';
  }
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
  const originalGroqKey = process.env.GROQ_API_KEY;
  const originalNvidiaKey = process.env.NVIDIA_API_KEY;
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

  // 11. Cloudflare menjawab gaya OpenAI (Gemma 4) -> 200
  {
    setCfCreds();
    global.fetch = async (url) => {
      if (String(url).includes('generativelanguage.googleapis.com')) {
        throw new Error('Tes ini tidak boleh memanggil Gemini: ' + url);
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    summary: 'Gemma OK.',
                    findings: [],
                    suggestions: [],
                    stockAlerts: [],
                  }),
                },
              },
            ],
          },
        }),
      };
    };
    const res = mockRes();
    await handler(
      mockReq({ url: '/sales-analysis', body: JSON.stringify({ storeId: 'toko-gemma-11', period: '7d' }) }),
      res
    );
    const data = parseBody(res);
    check(
      'CF gaya OpenAI (choices[0].message.content) -> 200 + summary',
      res.statusCode === 200 && data && data.summary === 'Gemma OK.',
      `(${res.statusCode} ${res.body.slice(0, 120)})`
    );
  }

  // 12. Groq visi: menu-import dengan GROQ_API_KEY -> 200 via Groq,
  //     Cloudflare TIDAK dipanggil.
  {
    setCfCreds();
    process.env.GROQ_API_KEY = 'dummy-groq-key-untuk-tes';
    let cfCalls = 0;
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('api.groq.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    items: [
                      {
                        name: 'Mie Pangsit Penuh',
                        price: 14000,
                        category: 'Makanan',
                        description: 'Mie ayam.',
                        crop: null,
                        photoIndex: 0,
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        };
      }
      if (u.includes('api.cloudflare.com')) {
        cfCalls += 1;
        throw new Error('Tes 12: Cloudflare tidak boleh dipanggil bila Groq sukses');
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/menu-import',
        body: JSON.stringify({
          storeId: 'toko-groq-12',
          photos: [TINY_PNG],
          categories: ['Makanan'],
        }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'Groq menu-import -> 200 via Groq, Cloudflare tidak dipanggil',
      res.statusCode === 200 &&
        data &&
        Array.isArray(data.items) &&
        data.items.length === 1 &&
        data.items[0].name === 'Mie Pangsit Penuh' &&
        data.items[0].price === 14000 &&
        cfCalls === 0,
      `(${res.statusCode} cfCalls=${cfCalls} ${res.body.slice(0, 120)})`
    );
  }

  // 13. Groq gagal (500) -> fallback Cloudflare -> 200.
  {
    setCfCreds();
    process.env.GROQ_API_KEY = 'dummy-groq-key-untuk-tes';
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('api.groq.com')) {
        return { ok: false, status: 500, json: async () => ({}) };
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              response: JSON.stringify({
                items: [
                  {
                    name: 'Mie Pangsit Penuh',
                    price: 14000,
                    category: 'Makanan',
                    description: '',
                    crop: null,
                    photoIndex: 0,
                  },
                ],
              }),
            },
          }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/menu-import',
        body: JSON.stringify({
          storeId: 'toko-groq-13',
          photos: [TINY_PNG],
          categories: ['Makanan'],
        }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'Groq gagal 500 -> fallback Cloudflare -> 200',
      res.statusCode === 200 &&
        data &&
        Array.isArray(data.items) &&
        data.items.length === 1 &&
        data.items[0].name === 'Mie Pangsit Penuh',
      `(${res.statusCode} ${res.body.slice(0, 120)})`
    );
  }

  // 14. Tanpa GROQ_API_KEY -> langsung Cloudflare (Groq tidak dipanggil).
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('api.groq.com')) {
        throw new Error('Tes 14: Groq tidak boleh dipanggil tanpa key');
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              response: JSON.stringify({
                items: [
                  {
                    name: 'Mie Pangsit Penuh',
                    price: 14000,
                    category: 'Makanan',
                    description: '',
                    crop: null,
                    photoIndex: 0,
                  },
                ],
              }),
            },
          }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/menu-import',
        body: JSON.stringify({
          storeId: 'toko-groq-14',
          photos: [TINY_PNG],
          categories: ['Makanan'],
        }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'Tanpa GROQ_API_KEY -> Cloudflare langsung -> 200',
      res.statusCode === 200 &&
        data &&
        Array.isArray(data.items) &&
        data.items[0].name === 'Mie Pangsit Penuh',
      `(${res.statusCode} ${res.body.slice(0, 120)})`
    );
  }

  // 15. Groq jawaban kosong -> fallback Cloudflare -> 200.
  {
    setCfCreds();
    process.env.GROQ_API_KEY = 'dummy-groq-key-untuk-tes';
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('api.groq.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { role: 'assistant', content: '   ' } }],
          }),
        };
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              response: JSON.stringify({
                items: [
                  {
                    name: 'Mie Pangsit Penuh',
                    price: 14000,
                    category: 'Makanan',
                    description: '',
                    crop: null,
                    photoIndex: 0,
                  },
                ],
              }),
            },
          }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/menu-import',
        body: JSON.stringify({
          storeId: 'toko-groq-15',
          photos: [TINY_PNG],
          categories: ['Makanan'],
        }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'Groq jawaban kosong -> fallback Cloudflare -> 200',
      res.statusCode === 200 &&
        data &&
        Array.isArray(data.items) &&
        data.items[0].name === 'Mie Pangsit Penuh',
      `(${res.statusCode} ${res.body.slice(0, 120)})`
    );
  }

  // 16. receipt-expense via Groq -> 200 (Cloudflare tidak dipanggil).
  {
    setCfCreds();
    process.env.GROQ_API_KEY = 'dummy-groq-key-untuk-tes';
    let cfCalls = 0;
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('api.groq.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    entries: [
                      {
                        date: '2026-11-29',
                        amount: 40000,
                        category: 'Bahan',
                        note: 'Belanja pasar',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        };
      }
      if (u.includes('api.cloudflare.com')) {
        cfCalls += 1;
        throw new Error('Tes 16: Cloudflare tidak boleh dipanggil bila Groq sukses');
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/receipt-expense',
        body: JSON.stringify({ storeId: 'toko-groq-16', photos: [TINY_PNG] }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'Groq receipt-expense -> 200 via Groq, Cloudflare tidak dipanggil',
      res.statusCode === 200 &&
        data &&
        Array.isArray(data.entries) &&
        data.entries.length === 1 &&
        data.entries[0].amount === 40000 &&
        cfCalls === 0,
      `(${res.statusCode} cfCalls=${cfCalls} ${res.body.slice(0, 120)})`
    );
  }

  // 17. Groq timeout (AbortError) -> fallback Cloudflare -> 200.
  {
    setCfCreds();
    process.env.GROQ_API_KEY = 'dummy-groq-key-untuk-tes';
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('api.groq.com')) {
        const err = new Error('The operation was aborted.');
        err.name = 'AbortError';
        throw err;
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              response: JSON.stringify({
                items: [
                  {
                    name: 'Mie Pangsit Penuh',
                    price: 14000,
                    category: 'Makanan',
                    description: '',
                    crop: null,
                    photoIndex: 0,
                  },
                ],
              }),
            },
          }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/menu-import',
        body: JSON.stringify({
          storeId: 'toko-groq-17',
          photos: [TINY_PNG],
          categories: ['Makanan'],
        }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'Groq timeout -> fallback Cloudflare -> 200',
      res.statusCode === 200 &&
        data &&
        Array.isArray(data.items) &&
        data.items[0].name === 'Mie Pangsit Penuh',
      `(${res.statusCode} ${res.body.slice(0, 120)})`
    );
  }

  // 18. NVIDIA visi: menu-import dengan NVIDIA_API_KEY (tanpa
  //     GROQ_API_KEY) -> 200 via NVIDIA (Llama 4 Scout), Groq +
  //     Cloudflare TIDAK dipanggil.
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    let cfCalls = 0;
    let nvidiaModel = '';
    global.fetch = async (url, init) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        nvidiaModel = requestModel(init);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    items: [
                      {
                        name: 'Mie Pangsit Penuh',
                        price: 14000,
                        category: 'Makanan',
                        description: 'Mie ayam.',
                        crop: null,
                        photoIndex: 0,
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        };
      }
      if (u.includes('api.groq.com')) {
        throw new Error('Tes 18: Groq tidak boleh dipanggil tanpa key');
      }
      if (u.includes('api.cloudflare.com')) {
        cfCalls += 1;
        throw new Error('Tes 18: Cloudflare tidak boleh dipanggil bila NVIDIA sukses');
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/menu-import',
        body: JSON.stringify({
          storeId: 'toko-nvidia-18',
          photos: [TINY_PNG],
          categories: ['Makanan'],
        }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'NVIDIA menu-import -> 200 via NVIDIA (Scout), Groq + Cloudflare tidak dipanggil',
      res.statusCode === 200 &&
        data &&
        Array.isArray(data.items) &&
        data.items.length === 1 &&
        data.items[0].name === 'Mie Pangsit Penuh' &&
        data.items[0].price === 14000 &&
        nvidiaModel === 'meta/llama-4-scout-17b-16e-instruct' &&
        cfCalls === 0,
      `(${res.statusCode} model=${nvidiaModel} cfCalls=${cfCalls} ${res.body.slice(0, 120)})`
    );
  }

  // 19. NVIDIA gagal (500) -> fallback Cloudflare -> 200.
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        return { ok: false, status: 500, json: async () => ({}) };
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              response: JSON.stringify({
                items: [
                  {
                    name: 'Mie Pangsit Penuh',
                    price: 14000,
                    category: 'Makanan',
                    description: '',
                    crop: null,
                    photoIndex: 0,
                  },
                ],
              }),
            },
          }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/menu-import',
        body: JSON.stringify({
          storeId: 'toko-nvidia-19',
          photos: [TINY_PNG],
          categories: ['Makanan'],
        }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'NVIDIA gagal 500 -> fallback Cloudflare -> 200',
      res.statusCode === 200 &&
        data &&
        Array.isArray(data.items) &&
        data.items[0].name === 'Mie Pangsit Penuh',
      `(${res.statusCode} ${res.body.slice(0, 120)})`
    );
  }

  // 20. NVIDIA 429 (limit menit 40 RPM habis) -> fallback
  //     Cloudflare -> 200 (bukan error ke aplikasi).
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        return { ok: false, status: 429, json: async () => ({}) };
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              response: JSON.stringify({
                items: [
                  {
                    name: 'Mie Pangsit Penuh',
                    price: 14000,
                    category: 'Makanan',
                    description: '',
                    crop: null,
                    photoIndex: 0,
                  },
                ],
              }),
            },
          }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/menu-import',
        body: JSON.stringify({
          storeId: 'toko-nvidia-20',
          photos: [TINY_PNG],
          categories: ['Makanan'],
        }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'NVIDIA 429 -> fallback Cloudflare -> 200',
      res.statusCode === 200 &&
        data &&
        Array.isArray(data.items) &&
        data.items[0].name === 'Mie Pangsit Penuh',
      `(${res.statusCode} ${res.body.slice(0, 120)})`
    );
  }

  // 21. Tanpa NVIDIA_API_KEY + tanpa GROQ_API_KEY -> langsung
  //     Cloudflare (NVIDIA tidak dipanggil).
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    delete process.env.NVIDIA_API_KEY;
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        throw new Error('Tes 21: NVIDIA tidak boleh dipanggil tanpa key');
      }
      if (u.includes('api.groq.com')) {
        throw new Error('Tes 21: Groq tidak boleh dipanggil tanpa key');
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              response: JSON.stringify({
                items: [
                  {
                    name: 'Mie Pangsit Penuh',
                    price: 14000,
                    category: 'Makanan',
                    description: '',
                    crop: null,
                    photoIndex: 0,
                  },
                ],
              }),
            },
          }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/menu-import',
        body: JSON.stringify({
          storeId: 'toko-nvidia-21',
          photos: [TINY_PNG],
          categories: ['Makanan'],
        }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'Tanpa key Groq + NVIDIA -> Cloudflare langsung -> 200',
      res.statusCode === 200 &&
        data &&
        Array.isArray(data.items) &&
        data.items[0].name === 'Mie Pangsit Penuh',
      `(${res.statusCode} ${res.body.slice(0, 120)})`
    );
  }

  // 22. Groq gagal (500) -> NVIDIA sukses -> 200 (Cloudflare TIDAK
  //     dipanggil) — urutan rantai tiga jalur.
  {
    setCfCreds();
    process.env.GROQ_API_KEY = 'dummy-groq-key-untuk-tes';
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    let cfCalls = 0;
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('api.groq.com')) {
        return { ok: false, status: 500, json: async () => ({}) };
      }
      if (u.includes('integrate.api.nvidia.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    items: [
                      {
                        name: 'Mie Pangsit Penuh',
                        price: 14000,
                        category: 'Makanan',
                        description: 'Mie ayam.',
                        crop: null,
                        photoIndex: 0,
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        };
      }
      if (u.includes('api.cloudflare.com')) {
        cfCalls += 1;
        throw new Error('Tes 22: Cloudflare tidak boleh dipanggil bila NVIDIA sukses');
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/menu-import',
        body: JSON.stringify({
          storeId: 'toko-nvidia-22',
          photos: [TINY_PNG],
          categories: ['Makanan'],
        }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'Groq gagal 500 -> NVIDIA sukses -> 200, Cloudflare tidak dipanggil',
      res.statusCode === 200 &&
        data &&
        Array.isArray(data.items) &&
        data.items.length === 1 &&
        data.items[0].name === 'Mie Pangsit Penuh' &&
        cfCalls === 0,
      `(${res.statusCode} cfCalls=${cfCalls} ${res.body.slice(0, 120)})`
    );
  }

  // 23. NVIDIA timeout (AbortError) -> fallback Cloudflare -> 200.
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        const err = new Error('The operation was aborted.');
        err.name = 'AbortError';
        throw err;
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              response: JSON.stringify({
                items: [
                  {
                    name: 'Mie Pangsit Penuh',
                    price: 14000,
                    category: 'Makanan',
                    description: '',
                    crop: null,
                    photoIndex: 0,
                  },
                ],
              }),
            },
          }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/menu-import',
        body: JSON.stringify({
          storeId: 'toko-nvidia-23',
          photos: [TINY_PNG],
          categories: ['Makanan'],
        }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'NVIDIA timeout -> fallback Cloudflare -> 200',
      res.statusCode === 200 &&
        data &&
        Array.isArray(data.items) &&
        data.items[0].name === 'Mie Pangsit Penuh',
      `(${res.statusCode} ${res.body.slice(0, 120)})`
    );
  }

  // 24. Diagnostik visi: NVIDIA 401 -> Cloudflare timeout -> 504
  //     ai_timeout + field `detail` rantai, message tetap ramah,
  //     tanpa nilai key di respons.
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        return { ok: false, status: 401, json: async () => ({}) };
      }
      if (u.includes('api.cloudflare.com')) {
        const err = new Error('The operation was aborted.');
        err.name = 'AbortError';
        throw err;
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/menu-import',
        body: JSON.stringify({
          storeId: 'toko-diag-24',
          photos: [TINY_PNG],
          categories: ['Makanan'],
        }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'NVIDIA 401 -> CF timeout -> 504 ai_timeout + detail rantai',
      res.statusCode === 504 &&
        data &&
        data.error === 'ai_timeout' &&
        data.message === 'AI terlalu lama menjawab. Coba lagi sebentar lagi.' &&
        data.detail ===
          'groq: skipped (no key); nvidia: 401; cloudflare: timeout 10s',
      `(${res.statusCode} ${res.body})`
    );
    check(
      'Detail 504 tidak membocorkan nilai key',
      !res.body.includes('dummy-nvidia-key-untuk-tes'),
      `(${res.body})`
    );
  }

  // 25. Diagnostik visi: NVIDIA 401 -> Cloudflare 500 -> 502
  //     ai_failed + field `detail` rantai.
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        return { ok: false, status: 401, json: async () => ({}) };
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ success: false, errors: [{ message: 'CF down' }] }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/menu-import',
        body: JSON.stringify({
          storeId: 'toko-diag-25',
          photos: [TINY_PNG],
          categories: ['Makanan'],
        }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'NVIDIA 401 -> CF 500 -> 502 ai_failed + detail rantai',
      res.statusCode === 502 &&
        data &&
        data.error === 'ai_failed' &&
        data.message === 'AI gagal menjawab. Coba lagi sebentar lagi.' &&
        data.detail ===
          'groq: skipped (no key); nvidia: 401; cloudflare: 500',
      `(${res.statusCode} ${res.body})`
    );
  }

  // 26. Diagnostik visi: Groq 401 -> NVIDIA 400 -> Cloudflare 403
  //     -> 502 ai_failed + detail tiga jalur (401/400 bukan terminal).
  {
    setCfCreds();
    process.env.GROQ_API_KEY = 'dummy-groq-key-untuk-tes';
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('api.groq.com')) {
        return { ok: false, status: 401, json: async () => ({}) };
      }
      if (u.includes('integrate.api.nvidia.com')) {
        return { ok: false, status: 400, json: async () => ({}) };
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: false,
          status: 403,
          json: async () => ({ success: false, errors: [{ message: 'CF forbidden' }] }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/menu-import',
        body: JSON.stringify({
          storeId: 'toko-diag-26',
          photos: [TINY_PNG],
          categories: ['Makanan'],
        }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'Groq 401 -> NVIDIA 400 -> CF 403 -> 502 ai_failed + detail 3 jalur',
      res.statusCode === 502 &&
        data &&
        data.error === 'ai_failed' &&
        data.message === 'AI gagal menjawab. Coba lagi sebentar lagi.' &&
        data.detail === 'groq: 401; nvidia: 400; cloudflare: 403',
      `(${res.statusCode} ${res.body})`
    );
  }

  // 27. NVIDIA model cadangan: Scout 404 (model pensiun / tidak
  //     ada) -> Nemotron 3.5 Super VL sukses -> 200 via NVIDIA,
  //     Cloudflare TIDAK dipanggil.
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    const modelsTried = [];
    let cfCalls = 0;
    global.fetch = async (url, init) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        const model = requestModel(init);
        modelsTried.push(model);
        if (model === 'meta/llama-4-scout-17b-16e-instruct') {
          return { ok: false, status: 404, json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    items: [
                      {
                        name: 'Mie Pangsit Penuh',
                        price: 14000,
                        category: 'Makanan',
                        description: 'Mie ayam.',
                        crop: null,
                        photoIndex: 0,
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        };
      }
      if (u.includes('api.cloudflare.com')) {
        cfCalls += 1;
        throw new Error('Tes 27: Cloudflare tidak boleh dipanggil bila model cadangan NVIDIA sukses');
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/menu-import',
        body: JSON.stringify({
          storeId: 'toko-nvidia-27',
          photos: [TINY_PNG],
          categories: ['Makanan'],
        }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'NVIDIA Scout 404 -> Super VL sukses -> 200, Cloudflare tidak dipanggil',
      res.statusCode === 200 &&
        data &&
        Array.isArray(data.items) &&
        data.items[0].name === 'Mie Pangsit Penuh' &&
        modelsTried.length === 2 &&
        modelsTried[0] === 'meta/llama-4-scout-17b-16e-instruct' &&
        modelsTried[1] === 'nvidia/nemotron-3.5-super-vl-120b-a12b' &&
        cfCalls === 0,
      `(${res.statusCode} models=${modelsTried.join(',')} cfCalls=${cfCalls} ${res.body.slice(0, 120)})`
    );
  }

  // 28. NVIDIA 402 (pelajaran SambaNova: 402 BUKAN terminal) ->
  //     fallback Cloudflare -> 200.
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        return { ok: false, status: 402, json: async () => ({}) };
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              response: JSON.stringify({
                items: [
                  {
                    name: 'Mie Pangsit Penuh',
                    price: 14000,
                    category: 'Makanan',
                    description: '',
                    crop: null,
                    photoIndex: 0,
                  },
                ],
              }),
            },
          }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/menu-import',
        body: JSON.stringify({
          storeId: 'toko-nvidia-28',
          photos: [TINY_PNG],
          categories: ['Makanan'],
        }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'NVIDIA 402 -> fallback Cloudflare -> 200',
      res.statusCode === 200 &&
        data &&
        Array.isArray(data.items) &&
        data.items[0].name === 'Mie Pangsit Penuh',
      `(${res.statusCode} ${res.body.slice(0, 120)})`
    );
  }

  // 29. Diagnostik visi: tanpa key Groq + tanpa key NVIDIA ->
  //     Cloudflare 500 -> 502 ai_failed + detail dua "skipped".
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    delete process.env.NVIDIA_API_KEY;
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        throw new Error('Tes 29: NVIDIA tidak boleh dipanggil tanpa key');
      }
      if (u.includes('api.groq.com')) {
        throw new Error('Tes 29: Groq tidak boleh dipanggil tanpa key');
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ success: false, errors: [{ message: 'CF down' }] }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/menu-import',
        body: JSON.stringify({
          storeId: 'toko-diag-29',
          photos: [TINY_PNG],
          categories: ['Makanan'],
        }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'Tanpa key Groq + NVIDIA -> CF 500 -> 502 ai_failed + detail skipped',
      res.statusCode === 502 &&
        data &&
        data.error === 'ai_failed' &&
        data.message === 'AI gagal menjawab. Coba lagi sebentar lagi.' &&
        data.detail ===
          'groq: skipped (no key); nvidia: skipped (no key); cloudflare: 500',
      `(${res.statusCode} ${res.body})`
    );
  }

  // 30. NVIDIA jawaban kosong -> fallback Cloudflare -> 200.
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { role: 'assistant', content: '   ' } }],
          }),
        };
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              response: JSON.stringify({
                items: [
                  {
                    name: 'Mie Pangsit Penuh',
                    price: 14000,
                    category: 'Makanan',
                    description: '',
                    crop: null,
                    photoIndex: 0,
                  },
                ],
              }),
            },
          }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/menu-import',
        body: JSON.stringify({
          storeId: 'toko-nvidia-30',
          photos: [TINY_PNG],
          categories: ['Makanan'],
        }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'NVIDIA jawaban kosong -> fallback Cloudflare -> 200',
      res.statusCode === 200 &&
        data &&
        Array.isArray(data.items) &&
        data.items[0].name === 'Mie Pangsit Penuh',
      `(${res.statusCode} ${res.body.slice(0, 120)})`
    );
  }

  // 31. NVIDIA receipt-expense -> 200 via NVIDIA, Cloudflare tidak dipanggil.
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    let cfCalls = 0;
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    entries: [
                      {
                        date: '2026-11-29',
                        amount: 40000,
                        category: 'Bahan',
                        note: 'Belanja pasar',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        };
      }
      if (u.includes('api.cloudflare.com')) {
        cfCalls += 1;
        throw new Error('Tes 31: Cloudflare tidak boleh dipanggil bila NVIDIA sukses');
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/receipt-expense',
        body: JSON.stringify({ storeId: 'toko-nvidia-31', photos: [TINY_PNG] }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'NVIDIA receipt-expense -> 200 via NVIDIA, Cloudflare tidak dipanggil',
      res.statusCode === 200 &&
        data &&
        Array.isArray(data.entries) &&
        data.entries.length === 1 &&
        data.entries[0].amount === 40000 &&
        cfCalls === 0,
      `(${res.statusCode} cfCalls=${cfCalls} ${res.body.slice(0, 120)})`
    );
  }

  // 32. TEKS via NVIDIA sukses: /sales-analysis dengan NVIDIA_API_KEY
  //     -> 200 via NVIDIA (Llama 4 Scout), Cloudflare + Gemini TIDAK
  //     dipanggil.
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    delete process.env.GEMINI_API_KEY;
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    let cfCalls = 0;
    let nvidiaModel = '';
    global.fetch = async (url, init) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        nvidiaModel = requestModel(init);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    summary: 'Penjualan minggu ini naik.',
                    findings: ['Mie Pangsit Jumbo paling laris.'],
                    suggestions: ['Tambah stok Bakso.'],
                    stockAlerts: [{ name: 'Bakso Sapi', daysLeft: 2 }],
                  }),
                },
              },
            ],
          }),
        };
      }
      if (u.includes('api.cloudflare.com')) {
        cfCalls += 1;
        throw new Error('Tes 32: Cloudflare tidak boleh dipanggil bila NVIDIA sukses');
      }
      if (u.includes('generativelanguage.googleapis.com')) {
        throw new Error('Tes 32: Gemini tidak boleh dipanggil bila NVIDIA sukses');
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/sales-analysis',
        body: JSON.stringify({ storeId: 'toko-teks-32', period: '7d', transactionCount: 10 }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'Teks sales-analysis -> 200 via NVIDIA (Scout), CF + Gemini tidak dipanggil',
      res.statusCode === 200 &&
        data &&
        data.summary === 'Penjualan minggu ini naik.' &&
        nvidiaModel === 'meta/llama-4-scout-17b-16e-instruct' &&
        cfCalls === 0,
      `(${res.statusCode} model=${nvidiaModel} cfCalls=${cfCalls} ${res.body.slice(0, 120)})`
    );
  }

  // 33. NVIDIA teks 429 (limit menit habis) -> fallback Cloudflare -> 200.
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    delete process.env.GEMINI_API_KEY;
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        return { ok: false, status: 429, json: async () => ({}) };
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              response: JSON.stringify({
                summary: 'Penjualan minggu ini naik.',
                findings: [],
                suggestions: [],
                stockAlerts: [],
              }),
            },
          }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/sales-analysis',
        body: JSON.stringify({ storeId: 'toko-teks-33', period: '7d', transactionCount: 10 }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'NVIDIA teks 429 -> fallback Cloudflare -> 200',
      res.statusCode === 200 && data && data.summary === 'Penjualan minggu ini naik.',
      `(${res.statusCode} ${res.body.slice(0, 120)})`
    );
  }

  // 34. NVIDIA teks 500 -> fallback Cloudflare -> 200.
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    delete process.env.GEMINI_API_KEY;
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        return { ok: false, status: 500, json: async () => ({}) };
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              response: JSON.stringify({
                summary: 'Penjualan minggu ini naik.',
                findings: [],
                suggestions: [],
                stockAlerts: [],
              }),
            },
          }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/sales-analysis',
        body: JSON.stringify({ storeId: 'toko-teks-34', period: '7d', transactionCount: 10 }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'NVIDIA teks 500 -> fallback Cloudflare -> 200',
      res.statusCode === 200 && data && data.summary === 'Penjualan minggu ini naik.',
      `(${res.statusCode} ${res.body.slice(0, 120)})`
    );
  }

  // 35. NVIDIA teks timeout (AbortError) -> fallback Cloudflare -> 200.
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    delete process.env.GEMINI_API_KEY;
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        const err = new Error('The operation was aborted.');
        err.name = 'AbortError';
        throw err;
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              response: JSON.stringify({
                summary: 'Penjualan minggu ini naik.',
                findings: [],
                suggestions: [],
                stockAlerts: [],
              }),
            },
          }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/sales-analysis',
        body: JSON.stringify({ storeId: 'toko-teks-35', period: '7d', transactionCount: 10 }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'NVIDIA teks timeout -> fallback Cloudflare -> 200',
      res.statusCode === 200 && data && data.summary === 'Penjualan minggu ini naik.',
      `(${res.statusCode} ${res.body.slice(0, 120)})`
    );
  }

  // 36. NVIDIA teks jawaban kosong -> fallback Cloudflare -> 200.
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    delete process.env.GEMINI_API_KEY;
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { role: 'assistant', content: '   ' } }],
          }),
        };
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              response: JSON.stringify({
                summary: 'Penjualan minggu ini naik.',
                findings: [],
                suggestions: [],
                stockAlerts: [],
              }),
            },
          }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/sales-analysis',
        body: JSON.stringify({ storeId: 'toko-teks-36', period: '7d', transactionCount: 10 }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'NVIDIA teks jawaban kosong -> fallback Cloudflare -> 200',
      res.statusCode === 200 && data && data.summary === 'Penjualan minggu ini naik.',
      `(${res.statusCode} ${res.body.slice(0, 120)})`
    );
  }

  // 37. Tanpa NVIDIA_API_KEY -> teks langsung Cloudflare (NVIDIA
  //     tidak dipanggil).
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.NVIDIA_API_KEY;
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        throw new Error('Tes 37: NVIDIA tidak boleh dipanggil tanpa key');
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              response: JSON.stringify({
                summary: 'Penjualan minggu ini naik.',
                findings: [],
                suggestions: [],
                stockAlerts: [],
              }),
            },
          }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/sales-analysis',
        body: JSON.stringify({ storeId: 'toko-teks-37', period: '7d', transactionCount: 10 }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'Tanpa NVIDIA_API_KEY -> teks langsung Cloudflare -> 200',
      res.statusCode === 200 && data && data.summary === 'Penjualan minggu ini naik.',
      `(${res.statusCode} ${res.body.slice(0, 120)})`
    );
  }

  // 38. NVIDIA teks model cadangan: Scout 404 (model pensiun) ->
  //     Nemotron 3.5 Super VL sukses -> 200 via NVIDIA, Cloudflare
  //     TIDAK dipanggil.
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    delete process.env.GEMINI_API_KEY;
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    let cfCalls = 0;
    let modelsTried = [];
    global.fetch = async (url, init) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        const model = requestModel(init);
        modelsTried.push(model);
        if (model === 'meta/llama-4-scout-17b-16e-instruct') {
          return { ok: false, status: 404, json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    summary: 'Penjualan minggu ini naik.',
                    findings: [],
                    suggestions: [],
                    stockAlerts: [],
                  }),
                },
              },
            ],
          }),
        };
      }
      if (u.includes('api.cloudflare.com')) {
        cfCalls += 1;
        throw new Error('Tes 38: Cloudflare tidak boleh dipanggil bila model cadangan sukses');
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/sales-analysis',
        body: JSON.stringify({ storeId: 'toko-teks-38', period: '7d', transactionCount: 10 }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'NVIDIA teks Scout 404 -> Nemotron sukses -> 200, Cloudflare tidak dipanggil',
      res.statusCode === 200 &&
        data &&
        data.summary === 'Penjualan minggu ini naik.' &&
        modelsTried.length === 2 &&
        modelsTried[0] === 'meta/llama-4-scout-17b-16e-instruct' &&
        modelsTried[1] === 'nvidia/nemotron-3.5-super-vl-120b-a12b' &&
        cfCalls === 0,
      `(${res.statusCode} models=${modelsTried.join(',')} cfCalls=${cfCalls} ${res.body.slice(0, 120)})`
    );
  }

  // 39. Diagnostik teks: NVIDIA 401 -> Cloudflare timeout -> Gemini
  //     timeout -> 504 ai_timeout + field `detail` rantai teks,
  //     message tetap ramah, tanpa key di respons.
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    process.env.GEMINI_API_KEY = 'dummy-key-untuk-tes';
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        return { ok: false, status: 401, json: async () => ({}) };
      }
      if (u.includes('api.cloudflare.com')) {
        const err = new Error('The operation was aborted.');
        err.name = 'AbortError';
        throw err;
      }
      if (u.includes('generativelanguage.googleapis.com')) {
        const err = new Error('The operation was aborted.');
        err.name = 'AbortError';
        throw err;
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/sales-analysis',
        body: JSON.stringify({ storeId: 'toko-diag-teks-39', period: '7d', transactionCount: 10 }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'NVIDIA 401 -> CF timeout -> Gemini timeout -> 504 ai_timeout + detail rantai teks',
      res.statusCode === 504 &&
        data &&
        data.error === 'ai_timeout' &&
        data.message === 'AI terlalu lama menjawab. Coba lagi sebentar lagi.' &&
        data.detail === 'nvidia: 401; cloudflare: timeout 10s; gemini: timeout 5s',
      `(${res.statusCode} ${res.body})`
    );
    check(
      'Detail 504 teks tidak membocorkan nilai key',
      !res.body.includes('dummy-nvidia-key-untuk-tes') &&
        !res.body.includes('dummy-key-untuk-tes'),
      `(${res.body})`
    );
  }

  // 40. Diagnostik teks: NVIDIA 401 -> Cloudflare 500 -> Gemini 429
  //     -> 502 ai_failed + field `detail` rantai teks.
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    process.env.GEMINI_API_KEY = 'dummy-key-untuk-tes';
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        return { ok: false, status: 401, json: async () => ({}) };
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ success: false, errors: [{ message: 'CF down' }] }),
        };
      }
      if (u.includes('generativelanguage.googleapis.com')) {
        return { ok: false, status: 429, json: async () => ({}) };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/sales-analysis',
        body: JSON.stringify({ storeId: 'toko-diag-teks-40', period: '7d', transactionCount: 10 }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'NVIDIA 401 -> CF 500 -> Gemini 429 -> 502 ai_failed + detail rantai teks',
      res.statusCode === 502 &&
        data &&
        data.error === 'ai_failed' &&
        data.message === 'AI gagal menjawab. Coba lagi sebentar lagi.' &&
        data.detail === 'nvidia: 401; cloudflare: 500; gemini: 429',
      `(${res.statusCode} ${res.body})`
    );
  }

  // 41. Diagnostik teks: tanpa key NVIDIA + tanpa key Gemini ->
  //     Cloudflare 500 -> 502 ai_failed + field `detail`
  //     "nvidia: skipped (no key); cloudflare: 500; gemini: skipped
  //     (no key)".
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.NVIDIA_API_KEY;
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        throw new Error('Tes 41: NVIDIA tidak boleh dipanggil tanpa key');
      }
      if (u.includes('generativelanguage.googleapis.com')) {
        throw new Error('Tes 41: Gemini tidak boleh dipanggil tanpa key');
      }
      if (u.includes('api.cloudflare.com')) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ success: false, errors: [{ message: 'CF down' }] }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/sales-analysis',
        body: JSON.stringify({ storeId: 'toko-diag-teks-41', period: '7d', transactionCount: 10 }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'Tanpa key NVIDIA + Gemini -> CF 500 -> 502 + detail skipped',
      res.statusCode === 502 &&
        data &&
        data.error === 'ai_failed' &&
        data.detail ===
          'nvidia: skipped (no key); cloudflare: 500; gemini: skipped (no key)',
      `(${res.statusCode} ${res.body})`
    );
  }

  // 42. product-complete: teks via NVIDIA + gambar via Cloudflare
  //     FLUX -> 200 (gambar tetap Cloudflare, tidak pindah ke NVIDIA).
  {
    setCfCreds();
    delete process.env.GROQ_API_KEY;
    delete process.env.GEMINI_API_KEY;
    process.env.NVIDIA_API_KEY = 'dummy-nvidia-key-untuk-tes';
    let imageCalls = 0;
    let nvidiaModel = '';
    global.fetch = async (url, init) => {
      const u = String(url);
      if (u.includes('integrate.api.nvidia.com')) {
        nvidiaModel = requestModel(init);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    category: 'Makanan',
                    priceEstimate: 14000,
                    description: 'Mie ayam gurih.',
                  }),
                },
              },
            ],
          }),
        };
      }
      if (u.includes('api.cloudflare.com')) {
        imageCalls += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              image:
                'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            },
          }),
        };
      }
      throw new Error('URL tak dikenal di mock: ' + u);
    };
    const res = mockRes();
    await handler(
      mockReq({
        url: '/product-complete',
        body: JSON.stringify({ name: 'Mie Pangsit Penuh', categories: ['Makanan'] }),
      }),
      res
    );
    const data = parseBody(res);
    check(
      'product-complete teks NVIDIA + gambar Cloudflare -> 200',
      res.statusCode === 200 &&
        data &&
        data.category === 'Makanan' &&
        data.priceEstimate === 14000 &&
        typeof data.imageDataUrl === 'string' &&
        data.imageDataUrl.startsWith('data:image/jpeg;base64,') &&
        nvidiaModel === 'meta/llama-4-scout-17b-16e-instruct' &&
        imageCalls === 1,
      `(${res.statusCode} model=${nvidiaModel} imageCalls=${imageCalls} ${res.body.slice(0, 120)})`
    );
  }

  global.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = originalKey;
  if (originalGroqKey === undefined) delete process.env.GROQ_API_KEY;
  else process.env.GROQ_API_KEY = originalGroqKey;
  if (originalNvidiaKey === undefined) delete process.env.NVIDIA_API_KEY;
  else process.env.NVIDIA_API_KEY = originalNvidiaKey;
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
