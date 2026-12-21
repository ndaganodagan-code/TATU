// Every 5 minutes: asks Nylon Pay about deposits and withdrawals that are still open,
// in case a webhook was missed. Does nothing unless PAYMENTS_PROVIDER=nylonpay.
import { getApi, cronAllowed } from '../_shared.mjs';

export const maxDuration = 60;

export async function GET(req) {
  if (!cronAllowed(req)) return Response.json({ error: 'Not allowed' }, { status: 401 });
  const api = getApi();
  if (!api) return Response.json({ ok: false, error: 'not configured' }, { status: 500 });
  const r = await api.reconcilePayments();
  if (r.checked) console.log('payments:', r.checked, 'checked,', r.changed, 'changed,', r.errors, 'errors');
  return Response.json({ ok: true, ...r });
}
