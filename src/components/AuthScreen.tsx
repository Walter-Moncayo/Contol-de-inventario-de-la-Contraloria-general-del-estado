import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, LogIn } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { User } from '../types';
import { ContraloriaLogo } from './ContraloriaLogo';

interface AuthScreenProps {
  onAuthenticated: (token: string, user: User) => void;
}

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const res = await apiRequest<{ token: string; user: User }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          identifier,
          password,
        }),
      });
      onAuthenticated(res.token, res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ocurrió un error al iniciar sesión.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col lg:flex-row">
      {/* Left Institutional Panel */}
      <div className="lg:w-5/12 bg-[#0B1426] border-b lg:border-b-0 lg:border-r border-slate-800 p-5 sm:p-8 lg:p-14 flex flex-col justify-between text-white relative overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.06]"
          style={{
            backgroundImage:
              'linear-gradient(to right, #94a3b8 1px, transparent 1px), linear-gradient(to bottom, #94a3b8 1px, transparent 1px)',
            backgroundSize: '36px 36px',
          }}
        />
        <div className="relative z-10">
          <div className="flex items-center gap-3.5">
            <ContraloriaLogo size={46} />
            <div>
              <span className="text-base sm:text-xl font-bold tracking-tight block leading-snug">
                Contraloría General del Estado
              </span>
              <span className="text-xs text-emerald-400 mt-0.5 block">
                Sistema Institucional de Gestión de Inventarios
              </span>
            </div>
          </div>

          <div className="mt-8 sm:mt-12 lg:mt-20 max-w-md">
            <h1 className="text-2xl sm:text-3xl lg:text-4xl font-bold tracking-tight text-white leading-tight [text-wrap:balance]">
              Control de inventarios, pedidos y egresos con trazabilidad total
            </h1>
            <p className="mt-3 sm:mt-4 text-slate-300 text-xs sm:text-sm leading-relaxed">
              Administra existencias por categoría, gestiona solicitudes de servidores con firma electrónica (.p12) y
              genera comprobantes N° 05023 y reportes institucionales en PDF o Excel.
            </p>
          </div>
        </div>

        <div className="relative z-10 mt-10 pt-8 border-t border-slate-800 space-y-5 text-xs text-slate-300">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            <div>
              <p className="font-semibold text-white">Control exclusivo de bodega</p>
              <p className="mt-1 text-slate-400">
                Solo el Administrador gestiona entradas, salidas, proveedores y creación de cuentas institucionales.
              </p>
            </div>
            <div>
              <p className="font-semibold text-white">Permisos y restricciones por rol</p>
              <p className="mt-1 text-slate-400">
                Separación estricta entre Administrador y Empleados (Servidores).
              </p>
            </div>
          </div>
          <p className="text-[11px] text-slate-400 leading-relaxed pt-3 border-t border-slate-800/80">
            Por favor, considere la política de austeridad y de restricción del gasto institucional así como su
            responsabilidad ambiental antes de imprimir un correo electrónico o documento.
          </p>
        </div>
      </div>

      {/* Right Authentication Portal — Login Only */}
      <div className="flex-1 bg-[#f4f6fa] flex items-center justify-center p-4 sm:p-8 lg:p-10">
        <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl shadow-sm p-5 sm:p-8">
          <div className="space-y-5">
            <div className="pb-4 border-b border-slate-200">
              <p className="text-xs font-semibold text-blue-800 tracking-wide">Portal de Acceso Institucional</p>
              <h2 className="mt-1.5 text-2xl font-bold text-slate-900">Iniciar sesión</h2>
              <p className="mt-1 text-sm text-slate-600">
                Ingresa con tu usuario, cédula o correo institucional y la contraseña asignada.
              </p>
            </div>

            {error && (
              <div role="alert" className="px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label htmlFor="identifier" className="block text-sm font-medium text-slate-700 mb-1.5">
                  Usuario, cédula o correo electrónico
                </label>
                <input
                  id="identifier"
                  type="text"
                  required
                  autoFocus
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="ej. usuario, cédula o @contraloria.gob.ec"
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700 focus:border-blue-700"
                />
              </div>

              <div>
                <label htmlFor="login_password" className="block text-sm font-medium text-slate-700 mb-1.5">
                  Contraseña
                </label>
                <div className="relative">
                  <input
                    id="login_password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Ingresa tu contraseña o clave temporal"
                    className="w-full px-3.5 py-2.5 pr-10 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700 focus:border-blue-700"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-[#0B1426] hover:bg-blue-900 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-60 cursor-pointer"
              >
                <LogIn className="w-4 h-4" />
                <span>{loading ? 'Verificando...' : 'Iniciar sesión'}</span>
              </button>
            </form>

            <div className="pt-3 border-t border-slate-200 text-xs text-slate-500 leading-relaxed">
              Las cuentas y contraseñas quedan guardadas de forma segura en la base de datos y en la bóveda en la nube.
              Si ingresas con una clave temporal por primera vez, el sistema te solicitará definir una contraseña
              personal.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
