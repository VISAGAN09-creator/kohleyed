// ============================================================================
// FIREBASE CLOUD FUNCTIONS ENTRY POINT
// ============================================================================
// Exports the Express app from server.cjs as a Firebase HTTPS Cloud Function.
// Firebase Hosting rewrites /api/** requests to this function.
//
// The predeploy script copies server.cjs and gateway/ into this directory
// so they are available in the Cloud Functions runtime.
// ============================================================================

const functions = require('firebase-functions');
const { app, reconcilePayments } = require('./server.cjs');

const runtimeSecrets = [
  'GMAIL_USER',
  'GMAIL_APP_PASSWORD',
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
];

exports.api = functions
  .runWith({
    secrets: runtimeSecrets,
  })
  .https.onRequest(app);

exports.paymentRecovery = functions
  .runWith({ secrets: runtimeSecrets })
  .pubsub.schedule('every 15 minutes')
  .onRun(() => reconcilePayments());
