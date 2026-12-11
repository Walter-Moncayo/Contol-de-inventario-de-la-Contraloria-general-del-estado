import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { User } from '../types';
import { ContraloriaLogo } from './ContraloriaLogo';

interface PasswordChecks {
  hasMinLen: boolean;
  hasUpper: boolean;
  hasLower: boolean;
  hasDigit: boolean;
  isValid: boolean;
}

function evaluatePassword(pwd: string): PasswordChecks {
  const hasMinLen = pwd.length >= 8;
  const hasUpper = /[A-Z]/.test(pwd);
  const hasLower = /[a-z]/.test(pwd);
  const hasDigit = /\d/.test(pwd);
  return {
    hasMinLen,
    hasUpper,
    hasLower,
    hasDigit,
    isValid: hasMinLen && hasUpper && hasLower && hasDigit,
  };
}

function PasswordRulesList({
  checks,
  confirmPassword,
  passwordsMatch,
}: {
  checks: PasswordChecks;
  confirmPassword: string;
  passwordsMatch: boolean;
}) {
  return (
    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5 text-[11px]">
      <p className="font-semibold text-slate-700">Requisitos de la nueva clave</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1">
        <RuleRow ok={checks.hasMinLen} text="Mínimo 8 caracteres" />
        <RuleRow ok={checks.hasUpper} text="Una mayúscula (A-Z)" />
        <RuleRow ok={checks.hasLower} text="Una minúscula (a-z)" />
        <RuleRow ok={checks.hasDigit} text="Un número (0-9)" />
      </div>
      {confirmPassword.length > 0 && (
        <p className={`pt-1 border-t border-slate-200 flex items-center gap-1.5 ${passwordsMatch ? 'text-emerald-700' : 'text-red-700'}`}>
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>{passwordsMatch ? 'Las contraseñas coinciden' : 'Las contraseñas no coinciden'}</span>
        </p>
      )}
    </div>
  );
}

function RuleRow({ ok, text }: { ok: boolean; text: string }) {
  return (
    <div className={`flex items-center gap-1.5 ${ok ? 'text-emerald-700' : 'text-slate-500'}`}>
      <CheckCircle2 className={`w-3 h-3 shrink-0 ${ok ? 'text-emerald-600' : 'text-slate-300'}`} />
      <span>{text}</span>
    </div>
  );
}

/* ==================== FORCED FIRST-LOGIN PASSWORD CHANGE SCREEN ==================== */

interface ForceChangePasswordScreenProps {
  user: User;
  onCompleted: (token: string, updatedUser: User) => void;
  onLogout: () => void;
}

export function ForceChangePasswordScreen({ user, onCompleted, onLogout }: ForceChangePasswordScreenProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const checks = evaluatePassword(newPassword);
  const passwordsMatch = confirmPassword.length > 0 && newPassword === confirmPassword;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');

    if (!currentPassword) {
      setError('Ingresa la clave temporal asignada para tu primer ingreso.');
      return;
    }
    if (!checks.isValid) {
      setError('La nueva contraseña debe tener mínimo 8 caracteres, mayúscula, minúscula y número.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Las contraseñas nuevas no coinciden.');
      return;
    }

    setSaving(true);
    try {
      const res = await apiRequest<{ token: string; user: User }>('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      });
      onCompleted(res.token, res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar tu contraseña.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#f4f6fa] flex flex-col items-center justify-center p-4 sm:p-8">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
        <div className="px-6 py-5 bg-[#0B1426] text-white flex items-center gap-3.5">
          <ContraloriaLogo size={40} />
          <div className="min-w-0">
            <p className="text-xs font-semibold text-emerald-400">Primer ingreso obligatorio</p>
            <h1 className="text-base font-bold leading-snug truncate">Cambio de clave temporal</h1>
          </div>
        </div>

        <div className="p-6 space-y-5">
          <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2.5 text-xs text-amber-950">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Hola, {user.nombre_completo}</p>
              <p className="mt-0.5 text-amber-900 leading-relaxed">
                Tu contraseña actual es temporal. Por seguridad, debes definir una nueva contraseña personal antes de acceder al sistema.
              </p>
            </div>
          </div>

          {error && (
            <div role="alert" className="px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="force_curr_pwd" className="block text-xs font-semibold text-slate-700 mb-1">
                Clave temporal actual
              </label>
              <div className="relative">
                <input
                  id="force_curr_pwd"
                  type={showCurrent ? 'text' : 'password'}
                  required
                  autoFocus
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Ingresa la clave temporal"
                  className="w-full px-3.5 py-2.5 pr-10 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
                <button
                  type="button"
                  onClick={() => setShowCurrent((p) => !p)}
                  aria-label={showCurrent ? 'Ocultar clave temporal' : 'Mostrar clave temporal'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  {showCurrent ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="force_new_pwd" className="block text-xs font-semibold text-slate-700 mb-1">
                Nueva contraseña personal
              </label>
              <div className="relative">
                <input
                  id="force_new_pwd"
                  type={showNew ? 'text' : 'password'}
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Mínimo 8 caracteres"
                  className="w-full px-3.5 py-2.5 pr-10 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                />
                <button
                  type="button"
                  onClick={() => setShowNew((p) => !p)}
                  aria-label={showNew ? 'Ocultar nueva contraseña' : 'Mostrar nueva contraseña'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="force_confirm_pwd" className="block text-xs font-semibold text-slate-700 mb-1">
                Confirmar nueva contraseña
              </label>
              <div className="relative">
                <input
                  id="force_confirm_pwd"
                  type={showConfirm ? 'text' : 'password'}
                  required
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Repite tu nueva contraseña"
                  className="w-full px-3.5 py-2.5 pr-10 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                />
                <button
                  type="button"
                  onClick={() => setShowConfirm((p) => !p)}
                  aria-label={showConfirm ? 'Ocultar confirmación' : 'Mostrar confirmación'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  {showConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <PasswordRulesList checks={checks} confirmPassword={confirmPassword} passwordsMatch={passwordsMatch} />

            <div className="pt-2 flex flex-col gap-2">
              <button
                type="submit"
                disabled={saving}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-[#0B1426] hover:bg-emerald-700 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-60 cursor-pointer"
              >
                <KeyRound className="w-4 h-4" />
                <span>{saving ? 'Guardando nueva clave...' : 'Actualizar clave y entrar'}</span>
              </button>

              <button
                type="button"
                onClick={onLogout}
                className="w-full flex items-center justify-center gap-2 py-2 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Cerrar sesión</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

/* ==================== CHANGE PASSWORD MODAL (DROPDOWN ACTION) ==================== */

interface ChangePasswordModalProps {
  onClose: () => void;
  onSuccess: (token: string, updatedUser: User) => void;
}

export function ChangePasswordModal({ onClose, onSuccess }: ChangePasswordModalProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const checks = evaluatePassword(newPassword);
  const passwordsMatch = confirmPassword.length > 0 && newPassword === confirmPassword;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');

    if (!currentPassword) {
      setError('Ingresa tu contraseña actual.');
      return;
    }
    if (!checks.isValid) {
      setError('La nueva contraseña debe tener mínimo 8 caracteres, mayúscula, minúscula y número.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Las contraseñas nuevas no coinciden.');
      return;
    }

    setSaving(true);
    try {
      const res = await apiRequest<{ token: string; user: User }>('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      });
      onSuccess(res.token, res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cambiar la contraseña.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-3 sm:p-4">
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md max-h-[92vh] overflow-y-auto shadow-xl">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-blue-900" />
            <h3 className="text-base font-bold text-slate-900">Cambiar clave</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar modal"
            className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div role="alert" className="px-4 py-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">
              {error}
            </div>
          )}

          <div>
            <label htmlFor="modal_curr_pwd" className="block text-xs font-semibold text-slate-700 mb-1">
              Contraseña actual
            </label>
            <div className="relative">
              <input
                id="modal_curr_pwd"
                type={showCurrent ? 'text' : 'password'}
                required
                autoFocus
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Ingresa tu contraseña vigente"
                className="w-full px-3.5 py-2 pr-10 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
              <button
                type="button"
                onClick={() => setShowCurrent((p) => !p)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                {showCurrent ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="modal_new_pwd" className="block text-xs font-semibold text-slate-700 mb-1">
              Nueva contraseña
            </label>
            <div className="relative">
              <input
                id="modal_new_pwd"
                type={showNew ? 'text' : 'password'}
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Mínimo 8 caracteres"
                className="w-full px-3.5 py-2 pr-10 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
              />
              <button
                type="button"
                onClick={() => setShowNew((p) => !p)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="modal_confirm_pwd" className="block text-xs font-semibold text-slate-700 mb-1">
              Confirmar nueva contraseña
            </label>
            <div className="relative">
              <input
                id="modal_confirm_pwd"
                type={showConfirm ? 'text' : 'password'}
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Repite la nueva contraseña"
                className="w-full px-3.5 py-2 pr-10 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
              />
              <button
                type="button"
                onClick={() => setShowConfirm((p) => !p)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                {showConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <PasswordRulesList checks={checks} confirmPassword={confirmPassword} passwordsMatch={passwordsMatch} />

          <div className="pt-2 border-t border-slate-200 flex justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#0B1426] hover:bg-emerald-700 rounded-lg disabled:opacity-60 cursor-pointer"
            >
              {saving ? 'Guardando...' : 'Actualizar clave'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
