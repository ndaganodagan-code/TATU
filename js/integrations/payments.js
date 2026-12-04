/*
 * TATU: payment and payout adapter (DISABLED).
 *
 * This is the single seam where an approved, licensed payment provider (for
 * example a mobile-money aggregator approved for gaming in Uganda) plugs in.
 * In production this code runs ONLY on the server; the browser never holds
 * provider keys and never sees card or wallet credentials.
 *
 * Activation requires ALL of:
 *   1. WP_CONFIG.realMoneyEnabled === true (server-side config, not client)
 *   2. A provider implementation registered below and configured with secrets
 *      stored in the server's secret manager
 *   3. Licence, tax, age-verification and KYC checks passing for the user
 * The demo satisfies none of these, so every call refuses.
 */
(function (root) {
  const DisabledProvider = {
    id: 'none',
    enabled: false,
    reason: 'Real-money features are disabled until licensing and an approved payment provider are confirmed.',
    // Collect an entry fee: would create a provider charge, then the server
    // posts a ledger 'deposit' + 'entry' transaction when the webhook confirms it.
    async createDeposit(/* { userId, amountUgx, msisdn, idempotencyKey } */) { throw new Error(this.reason); },
    // Pay a prize or refund: would create a provider disbursement after the
    // pool is settled and reviewed; ledger 'payout' rows are posted on success.
    async createPayout(/* { userId, amountUgx, settlementId, idempotencyKey } */) { throw new Error(this.reason); },
    // Verify and parse a provider webhook (signature check happens server-side).
    async handleWebhook(/* rawBody, headers */) { throw new Error(this.reason); }
  };
  const Payments = {
    provider: DisabledProvider,
    isLive() { return !!(root.WP_CONFIG && root.WP_CONFIG.realMoneyEnabled && this.provider.enabled); },
    register(p) { if (!root.WP_CONFIG || !root.WP_CONFIG.realMoneyEnabled) throw new Error('Refused: realMoneyEnabled is false.'); this.provider = p; }
  };
  root.WPPayments = Payments;
})(typeof window !== 'undefined' ? window : globalThis);
