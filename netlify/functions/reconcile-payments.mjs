// Every 5 minutes: asks Nylon Pay about deposits and withdrawals that are still open,
// in case a webhook was missed. Does nothing unless PAYMENTS_PROVIDER=nylonpay.
import { getApi } from '../lib/shared.mjs';

export default async () => {
  const api = getApi();
  if (!api) return;
  const r = await api.reconcilePayments();
  if (r.checked) console.log('payments:', r.checked, 'checked,', r.changed, 'changed,', r.errors, 'errors');
};

export const config = { schedule: '*/5 * * * *' };
