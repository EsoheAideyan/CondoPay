/**
 * Admin: record a manual payment (cash / cheque / e-Transfer received)
 * against one invoice. POST /api/invoices/:id/payments.
 *
 * The amount is pre-filled with the remaining balance. All money rules
 * (no overpaying, no paying cancelled/paid invoices) are enforced by the
 * API; its error messages are shown right in the form.
 */

import { FormEvent, useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiFetch } from '../lib/api';
import type { Invoice } from '../types';
import { inputClassName, labelClassName } from './AppLayout';

interface RecordPaymentDialogProps {
  invoice: Invoice;
  onClose: () => void;
  /** Called after a successful save so the page can reload invoices. */
  onRecorded: (message: string) => void;
}

export function RecordPaymentDialog({ invoice, onClose, onRecorded }: RecordPaymentDialogProps) {
  const { token } = useAuth();
  const [amount, setAmount] = useState(Number(invoice.balance_due).toFixed(2));
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Escape closes the dialog (unless a save is in progress)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, saving]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setError('');
    setSaving(true);
    try {
      const data = await apiFetch<{ invoice: { status: string; balanceDue: string } }>(
        `/api/invoices/${invoice.id}/payments`,
        { method: 'POST', body: JSON.stringify({ amount, note: note || null }) },
        token
      );
      const balance = Number(data.invoice.balanceDue);
      onRecorded(
        data.invoice.status === 'paid'
          ? `Payment recorded — ${invoice.period_label} is now paid in full.`
          : `Payment recorded — $${balance.toFixed(2)} still owing on ${invoice.period_label}.`
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not record payment');
      setSaving(false);
    }
  };

  const tenant = [invoice.first_name, invoice.last_name].filter(Boolean).join(' ');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="record-payment-heading"
        className="w-full max-w-md rounded-2xl border border-[#e7e4e8] bg-white p-6 shadow-xl dark:border-slate-700 dark:bg-slate-800"
      >
        <h2 id="record-payment-heading" className="text-lg font-semibold text-[#263449] dark:text-white">
          Record payment
        </h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          {invoice.period_label} · Unit {invoice.unit_no ?? '—'}
          {invoice.building_name ? ` · ${invoice.building_name}` : ''}
          {tenant ? ` · ${tenant}` : ''}
        </p>

        <dl className="mt-4 grid grid-cols-3 gap-2 rounded-xl bg-[#f7f6fa] p-3 text-sm dark:bg-slate-900/60">
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">Invoice</dt>
            <dd className="font-medium text-[#263449] dark:text-white">${Number(invoice.amount).toFixed(2)}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">Paid</dt>
            <dd className="font-medium text-[#263449] dark:text-white">${Number(invoice.amount_paid).toFixed(2)}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">Balance</dt>
            <dd className="font-semibold text-[#2c5282] dark:text-[#a9c8ed]">${Number(invoice.balance_due).toFixed(2)}</dd>
          </div>
        </dl>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div>
            <label htmlFor="payment-amount" className={labelClassName}>
              Amount received (CAD)
            </label>
            <input
              id="payment-amount"
              type="number"
              inputMode="decimal"
              min="0.01"
              step="0.01"
              required
              autoFocus
              className={inputClassName}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="payment-note" className={labelClassName}>
              Note <span className="font-normal text-slate-500">(optional)</span>
            </label>
            <input
              id="payment-note"
              maxLength={500}
              className={inputClassName}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Cheque #104, cash, e-Transfer ref"
            />
          </div>

          {error && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-full border border-[#d9dce7] px-4 py-2 text-sm font-medium text-[#34445a] hover:bg-[#f0eff4] disabled:opacity-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !amount}
              className="rounded-full bg-[#2c5282] px-4 py-2 text-sm font-medium text-white hover:bg-[#234371] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2c5282] disabled:opacity-50 dark:bg-[#4a74a8] dark:hover:bg-[#5a84b8]"
            >
              {saving ? 'Saving…' : 'Record payment'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
