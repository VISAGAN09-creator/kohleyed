const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const ts = require('typescript');
process.env.RAZORPAY_KEY_ID = 'rzp_test_mock';
process.env.RAZORPAY_KEY_SECRET = 'mock_secret';
const cwd = process.cwd();
process.chdir(os.tmpdir());
const { createPaymentOrderRequest, resolveCheckoutItems } = require('../server.cjs');
process.chdir(cwd);
const gateway = require('../gateway/razorpay.cjs');
const requests = [];
let returnedAmount;
global.fetch = async (url, options) => {
  assert.equal(url, 'https://api.razorpay.com/v1/orders');
  const body = JSON.parse(options.body);
  requests.push(body);
  return { ok: true, json: async () => ({ id: 'order_mock', currency: 'INR', amount: returnedAmount ?? body.amount }) };
};
const orderFetch = global.fetch;

function testDatabase(stored) {
  const documents = new Map();
  const reference = (name, id) => ({
    id,
    path: `${name}/${id}`,
    get: async () => ({ exists: documents.has(`${name}/${id}`), data: () => structuredClone(documents.get(`${name}/${id}`)) }),
  });
  const collection = (name) => ({ doc: (id) => reference(name, id) });
  const write = (ref, value, options) => {
    const next = options?.merge ? { ...(documents.get(ref.path) || {}), ...structuredClone(value) } : structuredClone(value);
    documents.set(ref.path, next);
    stored.push({ name: ref.path.split('/')[0], id: ref.id, value: next });
  };
  return {
    collection,
    runTransaction: async (callback) => callback({
      get: async (ref) => ({ exists: documents.has(ref.path), data: () => structuredClone(documents.get(ref.path)) }),
      create: (ref, value) => write(ref, value),
      set: (ref, value, options) => write(ref, value, options),
      update: (ref, value) => write(ref, value, { merge: true }),
    }),
  };
}

async function checkout({ price = 1, quantity = 1, state = 'Tamil Nadu', extra = {}, product = {}, mismatch = false } = {}) {
  requests.length = 0;
  returnedAmount = mismatch ? 200 : undefined;
  const stored = [];
  const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await createPaymentOrderRequest({ body: {
    checkoutAttemptId: 'attempt_payment_amount_0001',
    items: [{ id: 'others-667-XXL', quantity, size: 'XXL', price: 0.01 }],
    customer: { name: 'Dummy', email: 'dummy@example.invalid', phone: '9999999999' },
    shipping: { country: 'IN', state, pinCode: '600001', city: 'Dummy', doorNo: '1', addressLine1: 'Dummy' },
    ...extra,
  } }, res, {
    database: testDatabase(stored),
    paymentGateway: gateway,
    resolveProduct: async () => ({ collectionName: 'Others', docId: '667', selectedSize: 'XXL', data: { name: '667', price, sizes: { XXL: 100 }, ...product } }),
    validateInventory: async (items) => { assert.equal(items.length, 1); assert.equal(items[0].quantity, quantity); },
    lookupPin: async () => state,
  });
  return { res, stored, request: requests[0] };
}

test('₹1 + ₹60 creates exactly 6100 paise and persists one item and the same total', async () => {
  const { res, stored, request } = await checkout();
  assert.equal(res.code, 200);
  assert.deepEqual(res.body.pricing, { subtotalAmount: 1, taxAmount: 0, shippingAmount: 60, totalAmount: 61 });
  assert.equal(request.amount, 6100);
  assert.equal(request.currency, 'INR');
  assert.equal(res.body.gatewayData.amount, 6100);
  assert.equal(res.body.razorpayOrderId, 'order_mock');
  assert.match(res.body.orderId, /^KHL-/);
  const pending = stored.find((entry) => entry.name === 'pendingOrders')?.value;
  assert.equal(pending.items.length, 1);
  assert.equal(pending.totalAmount, 61);
  assert.match(pending.kohleyedOrderId, /^KHL-/);
  assert.equal(pending.orderStatus, 'AWAITING_PAYMENT');
});

test('the same checkout attempt reuses its Kohleyed and Razorpay order records', async () => {
  requests.length = 0;
  returnedAmount = undefined;
  const stored = [];
  const database = testDatabase(stored);
  const body = {
    checkoutAttemptId: 'attempt_payment_retry_0001',
    items: [{ id: 'others-667-XXL', quantity: 1, size: 'XXL' }],
    customer: { name: 'Dummy', email: 'dummy@example.invalid', phone: '9999999999' },
    shipping: { country: 'IN', state: 'Tamil Nadu', pinCode: '600001', city: 'Dummy', doorNo: '1', addressLine1: 'Dummy' },
  };
  const dependencies = {
    database, paymentGateway: gateway,
    resolveProduct: async () => ({ collectionName: 'Others', docId: '667', selectedSize: 'XXL', data: { name: '667', price: 1, sizes: { XXL: 100 } } }),
    validateInventory: async () => {}, lookupPin: async () => 'Tamil Nadu',
  };
  const first = { status(code) { this.code = code; return this; }, json(value) { this.body = value; return this; } };
  const second = { status(code) { this.code = code; return this; }, json(value) { this.body = value; return this; } };
  await createPaymentOrderRequest({ body }, first, dependencies);
  await createPaymentOrderRequest({ body }, second, dependencies);
  assert.equal(first.code, 200);
  assert.equal(second.code, 200);
  assert.equal(first.body.orderId, second.body.orderId);
  assert.equal(first.body.razorpayOrderId, second.body.razorpayOrderId);
  assert.equal(requests.length, 1);
  assert.equal(stored.filter((entry) => entry.name === 'pendingOrders').at(-1).value.paymentStatus, 'PENDING');
});

test('prices, quantities, decimal paise and shipping slabs change the real gateway amount', async () => {
  for (const [options, amount] of [
    [{ price: 99.99 }, 15999], [{ quantity: 3 }, 6300], [{ quantity: 4 }, 12400],
    [{ state: 'Kerala' }, 8100], [{ price: 0.29, quantity: 3 }, 6087],
  ]) {
    const { res, request } = await checkout(options);
    assert.equal(res.code, 200);
    assert.equal(request.amount, amount);
  }
});

test('client amount, tax, shipping and unsupported discount/coupon cannot change the charge', async () => {
  const { res, request } = await checkout({ extra: { amount: 2, totalAmount: 2, shippingAmount: 0, taxAmount: -60, discountAmount: 60, coupon: 'FREE' } });
  assert.equal(res.code, 200);
  assert.equal(request.amount, 6100);
  assert.equal(res.body.pricing.taxAmount, 0);
});

test('missing or invalid catalog prices fail before any Razorpay order is created', async () => {
  for (const price of [undefined, null, '', 0, -1, 'bad', 0.001]) {
    const { res, stored, request } = await checkout({ product: { price } });
    assert.equal(res.body.success, false);
    assert.equal(request, undefined);
    assert.equal(stored.length, 0);
  }
});

test('invalid quantities, identifiers and variants are rejected by authoritative resolution', async () => {
  const resolver = async () => ({ data: { price: 1 }, selectedSize: 'XXL' });
  for (const item of [{ id: '', quantity: 1 }, { id: 'p', quantity: 0 }, { id: 'p', quantity: 1.5 }, { id: 'p', quantity: 1, size: 'S' }]) {
    await assert.rejects(resolveCheckoutItems([item], resolver));
  }
});

test('provider returning 200 paise for a 6100 paise order leaves the durable pending context unpaid', async () => {
  const { res, stored } = await checkout({ mismatch: true });
  assert.equal(res.code, 500);
  assert.equal(res.body.success, false);
  const pending = stored.find((entry) => entry.name === 'pendingOrders')?.value;
  assert.equal(pending.paymentStatus, 'PENDING');
  assert.equal(pending.razorpayOrderId, undefined);
});

test('signed callback must match the persisted amount; missing expected amount fails closed', async () => {
  global.fetch = async () => ({ ok: true, json: async () => ({ id: 'pay_mock', order_id: 'order_mock', status: 'captured', currency: 'INR', amount: 200 }) });
  try {
    const paymentData = { razorpay_order_id: 'order_mock', razorpay_payment_id: 'pay_mock', razorpay_signature: crypto.createHmac('sha256', 'mock_secret').update('order_mock|pay_mock').digest('hex') };
    for (const totalAmount of [61, undefined]) {
      assert.equal((await gateway.verifyPayment({ orderId: 'order_mock', paymentData, orderDetails: { totalAmount } })).verified, false);
    }
  } finally { global.fetch = orderFetch; }
});

test('frontend opens only the backend order with a matching displayed amount and currency', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/lib/paymentGateway.ts'), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const module = { exports: {} };
  new Function('exports', 'module', code)(module.exports, module);
  const opened = [];
  global.window = { Razorpay: class { constructor(options) { this.options = options; } on() {} open() { opened.push(this.options); } } };
  const orderData = { orderId: 'KHL-test-order', razorpayOrderId: 'order_mock', amount: 61, currency: 'INR', gatewayData: { keyId: 'rzp_test_mock', razorpayOrderId: 'order_mock', amount: 6100 } };
  const context = { name: 'Dummy', email: 'dummy@example.invalid', phone: '', itemCount: 1, expectedAmountPaise: 6100, orderData };
  const errors = [];
  const callbacks = { onSuccess() {}, onDismiss() {}, onError: (error) => errors.push(error) };
  module.exports.openCheckout(context, callbacks);
  assert.equal(opened[0].order_id, 'order_mock');
  assert.equal(opened[0].amount, 6100);
  for (const data of [{ ...orderData, amount: 2 }, { ...orderData, razorpayOrderId: 'other' }, { ...orderData, currency: 'USD' }, { ...orderData, gatewayData: { ...orderData.gatewayData, amount: 200 } }, { ...orderData, amount: 2, gatewayData: { ...orderData.gatewayData, amount: 200 } }]) {
    module.exports.openCheckout({ ...context, orderData: data }, callbacks);
  }
  assert.equal(opened.length, 1);
  assert.equal(errors.length, 5);
  delete global.window;
});
