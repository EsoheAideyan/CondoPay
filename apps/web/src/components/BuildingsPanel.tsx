/**
 * Admin: list buildings and add new ones.
 *
 * Tenants choose from this list when registering, so a building must exist
 * here before anyone can sign up for it.
 */

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiFetch } from '../lib/api';
import type { Building } from '../types';
import { inputClassName, labelClassName } from './AppLayout';

export function BuildingsPanel() {
  const { token } = useAuth();
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [loadError, setLoadError] = useState('');
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [success, setSuccess] = useState('');

  const loadBuildings = useCallback(() => {
    apiFetch<{ buildings: Building[] }>('/api/buildings')
      .then((data) => {
        setBuildings(data.buildings);
        setLoadError('');
      })
      .catch((err) =>
        setLoadError(err instanceof ApiError ? err.message : 'Could not load buildings')
      );
  }, []);

  useEffect(() => {
    loadBuildings();
  }, [loadBuildings]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setFormError('');
    setSuccess('');
    setSaving(true);
    try {
      const data = await apiFetch<{ building: Building }>(
        '/api/buildings',
        { method: 'POST', body: JSON.stringify({ name }) },
        token
      );
      setName('');
      setSuccess(`Added “${data.building.name}”.`);
      loadBuildings();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Could not add building');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      aria-labelledby="buildings-heading"
      className="mt-6 rounded-2xl border border-[#e7e4e8] bg-white/90 p-6 shadow-[0_20px_55px_-32px_rgba(38,52,73,0.38)] backdrop-blur-md dark:border-slate-700/80 dark:bg-slate-800/90"
    >
      <h2 id="buildings-heading" className="text-lg font-semibold text-[#263449] dark:text-white">
        Buildings
      </h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
        Tenants choose from this list when they register.
      </p>

      <form onSubmit={handleSubmit} className="mt-4 flex flex-wrap items-end gap-3">
        <div className="min-w-[14rem] flex-1">
          <label htmlFor="new-building-name" className={labelClassName}>
            New building name
          </label>
          <input
            id="new-building-name"
            required
            maxLength={120}
            className={inputClassName}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Maple Heights"
          />
        </div>
        <button
          type="submit"
          disabled={saving || !name.trim()}
          className="rounded-full bg-[#2c5282] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#234371] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2c5282] disabled:opacity-50 dark:bg-[#4a74a8] dark:hover:bg-[#5a84b8]"
        >
          {saving ? 'Adding…' : 'Add building'}
        </button>
      </form>

      {formError && (
        <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">
          {formError}
        </p>
      )}
      {success && (
        <p role="status" className="mt-2 text-sm text-green-700 dark:text-green-400">
          {success}
        </p>
      )}

      {loadError ? (
        <p role="alert" className="mt-4 text-sm text-red-600 dark:text-red-400">
          {loadError}
        </p>
      ) : buildings.length === 0 ? (
        <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">
          No buildings yet. Add one so tenants can register.
        </p>
      ) : (
        <ul className="mt-4 flex flex-wrap gap-2" aria-label="Existing buildings">
          {buildings.map((b) => (
            <li
              key={b.id}
              className="rounded-full border border-[#d9dce7] bg-[#f7f6fa]/90 px-3 py-1 text-sm text-[#34445a] dark:border-slate-600 dark:bg-slate-900/60 dark:text-slate-200"
            >
              {b.name}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
