import { useEffect, useState, type FormEvent } from 'react';
import { Plus, Pencil, ShieldCheck, Search, X, History } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { AuthAuditEvent, User, UserRole } from '../types';

interface UsuariosViewProps {
  currentUser: User;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

export function UsuariosView({ currentUser, onNotify }: UsuariosViewProps) {
  const [usuarios, setUsuarios] = useState<User[]>([]);
  const [auditEvents, setAuditEvents] = useState<AuthAuditEvent[]>([]);
  const [showAudit, setShowAudit] = useState(false);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<'TODOS' | UserRole>('TODOS');

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<User | null>(null);
  const [nombreCompleto, setNombreCompleto] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [cedula, setCedula] = useState('');
  const [cargo, setCargo] = useState('');
  const [unidad, setUnidad] = useState('');
  const [rol, setRol] = useState<UserRole>('EMPLEADO');
  const [activo, setActivo] = useState(true);
  const [password, setPassword] = useState('');
  const [claveTemporal, setClaveTemporal] = useState(true);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  async function loadUsers() {
    setLoading(true);
    try {
      const data = await apiRequest<User[]>('/api/usuarios');
      setUsuarios(data);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Error al cargar usuarios.');
    } finally {
      setLoading(false);
    }
  }

  async function toggleAuditPanel() {
    const next = !showAudit;
    setShowAudit(next);
    if (next) {
      setLoadingAudit(true);
      try {
        const events = await apiRequest<AuthAuditEvent[]>('/api/auth/auditoria');
        setAuditEvents(events);
      } catch (err) {
        onNotify('error', err instanceof Error ? err.message : 'No se pudo cargar la bitácora.');
      } finally {
        setLoadingAudit(false);
      }
    }
  }

  useEffect(() => {
    loadUsers();
  }, []);

  function openCreate() {
    setEditing(null);
    setNombreCompleto('');
    setUsername('');
    setEmail('');
    setCedula('');
    setCargo('');
    setUnidad('');
    setRol('EMPLEADO');
    setActivo(true);
    setPassword('');
    setClaveTemporal(true);
    setFormError('');
    setModalOpen(true);
  }

  function openEdit(u: User) {
    setEditing(u);
    setNombreCompleto(u.nombre_completo);
    setUsername(u.username);
    setEmail(u.email);
    setCedula(u.cedula || '');
    setCargo(u.cargo || '');
    setUnidad(u.unidad || '');
    setRol(u.rol);
    setActivo(u.activo === 1);
    setPassword('');
    setClaveTemporal(true);
    setFormError('');
    setModalOpen(true);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setFormError('');
    setSaving(true);
    try {
      if (editing) {
        await apiRequest(`/api/usuarios/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            nombre_completo: nombreCompleto.trim(),
            email: email.trim(),
            cedula: cedula.trim(),
            cargo: cargo.trim(),
            unidad: unidad.trim(),
            rol,
            activo: activo ? 1 : 0,
            password: password || undefined,
            clave_temporal: password ? claveTemporal : undefined,
          }),
        });
        onNotify('success', 'Usuario actualizado correctamente.');
      } else {
        await apiRequest('/api/usuarios', {
          method: 'POST',
          body: JSON.stringify({
            nombre_completo: nombreCompleto.trim(),
            username: username.trim(),
            email: email.trim(),
            cedula: cedula.trim(),
            cargo: cargo.trim(),
            unidad: unidad.trim(),
            rol,
            password,
            clave_temporal: claveTemporal,
          }),
        });
        onNotify(
          'success',
          claveTemporal
            ? 'Usuario creado con clave temporal para primer ingreso.'
            : 'Usuario creado correctamente.'
        );
      }
      setModalOpen(false);
      await loadUsers();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Error al guardar usuario.');
    } finally {
      setSaving(false);
    }
  }

  const filteredUsuarios = usuarios.filter((u) => {
    if (roleFilter !== 'TODOS' && u.rol !== roleFilter) return false;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      u.nombre_completo.toLowerCase().includes(q) ||
      u.username.toLowerCase().includes(q) ||
      u.email.toLowerCase().includes(q) ||
      (u.cedula || '').toLowerCase().includes(q) ||
      (u.cargo || '').toLowerCase().includes(q) ||
      (u.unidad || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      {/* Role Permissions & Restrictions Summary */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 grid grid-cols-1 lg:grid-cols-2 gap-5 sm:gap-6">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <ShieldCheck className="w-4 h-4 text-blue-800" />
            <span>Administrador (ADMIN)</span>
          </div>
          <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
            <span className="font-semibold text-slate-800">Permisos:</span> Único autorizado para registrar ingresos
            (entradas), gestionar catálogo (productos, categorías, proveedores), aprobar salidas/pedidos, ver todos
            los reportes y administrar servidores y claves.
          </p>
          <p className="mt-1 text-xs text-slate-500 leading-relaxed">
            <span className="font-semibold text-slate-700">Restricciones:</span> El número de egreso es automático e
            inmutable para evitar duplicados.
          </p>
        </div>

        <div>
          <p className="text-sm font-semibold text-slate-900">Empleado / Servidor (EMPLEADO)</p>
          <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
            <span className="font-semibold text-slate-800">Permisos:</span> Consulta Panel General, catálogo de
            productos, categorías, realiza pedidos desde su equipo y consulta su apartado de reportes e impresiones en PDF/Excel.
          </p>
          <p className="mt-1 text-xs text-slate-500 leading-relaxed">
            <span className="font-semibold text-slate-700">Restricciones:</span> Sin acceso a{' '}
            <span className="font-semibold">Proveedores</span>,{' '}
            <span className="font-semibold">Movimientos (Entradas, Salidas y Ajustes)</span>, edición del catálogo,
            aprobación de egresos ni gestión de usuarios.
          </p>
        </div>
      </div>

      {/* Header + Action */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Servidores públicos, empleados y cuentas ({filteredUsuarios.length})
            </h2>
            <p className="text-xs text-slate-500">
              Incluye el listado oficial de servidores cargados como empleados · Asigna o actualiza contraseñas aquí
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
            <div className="relative w-full sm:w-auto">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar nombre, cédula, unidad..."
                className="w-full sm:w-52 pl-8 pr-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>
            <select
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value as 'TODOS' | UserRole)}
              className="w-full sm:w-auto px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-700"
            >
              <option value="TODOS">Todos los roles</option>
              <option value="ADMIN">Administradores</option>
              <option value="EMPLEADO">Empleados / Servidores</option>
            </select>
            <button
              type="button"
              onClick={() => void toggleAuditPanel()}
              className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                showAudit
                  ? 'bg-blue-50 border-blue-300 text-blue-900'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              <span>Bitácora de claves</span>
            </button>
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-slate-900 hover:bg-blue-900 text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Nuevo usuario</span>
            </button>
          </div>
        </div>

        {showAudit && (
          <div className="px-4 sm:px-6 py-4 bg-slate-50 border-b border-slate-200 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wide">
                Bitácora reciente de activaciones, registros y actualizaciones de contraseña
              </h3>
              <button
                type="button"
                onClick={() => setShowAudit(false)}
                className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                Ocultar
              </button>
            </div>
            {loadingAudit ? (
              <p className="text-xs text-slate-500">Cargando bitácora...</p>
            ) : auditEvents.length === 0 ? (
              <p className="text-xs text-slate-500">Aún no hay eventos registrados.</p>
            ) : (
              <div className="max-h-56 overflow-y-auto border border-slate-200 rounded-lg bg-white divide-y divide-slate-100">
                {auditEvents.map((ev) => (
                  <div key={ev.id} className="px-3.5 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-semibold text-slate-900">{ev.accion}</span>
                      {ev.afectado_nombre && (
                        <span className="text-slate-600"> · {ev.afectado_nombre}</span>
                      )}
                      <p className="text-[11px] text-slate-500 truncate">{ev.detalle}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <span
                        className={`text-[11px] font-semibold ${
                          ev.estado === 'EXITO'
                            ? 'text-emerald-700'
                            : ev.estado === 'BLOQUEADO'
                              ? 'text-amber-700'
                              : 'text-red-700'
                        }`}
                      >
                        {ev.estado}
                      </span>
                      <p className="text-[10px] text-slate-400 tabular-nums">
                        {ev.creado_en} · {ev.ip_origen}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {loading ? (
          <div className="p-6 space-y-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="h-10 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Servidor / Nombre</th>
                  <th className="py-3 px-4">Cédula / Usuario</th>
                  <th className="py-3 px-4">Cargo y Unidad</th>
                  <th className="py-3 px-4">Correo</th>
                  <th className="py-3 px-4">Rol</th>
                  <th className="py-3 px-4">Estado</th>
                  <th className="py-3 px-4 text-right">Editar</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {filteredUsuarios.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-medium text-slate-900">
                      {u.nombre_completo}
                      {u.id === currentUser.id && (
                        <span className="ml-2 text-xs text-blue-700 font-normal">(Tú)</span>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                      {u.cedula || u.username}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 max-w-xs">
                      <p className="font-medium text-slate-800 truncate">{u.unidad || '—'}</p>
                      {u.cargo && <p className="text-[11px] text-slate-500 truncate">{u.cargo}</p>}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">{u.email}</td>
                    <td className="py-3 px-4 text-xs font-semibold text-slate-800 whitespace-nowrap">{u.rol}</td>
                    <td className="py-3 px-4 text-xs whitespace-nowrap">
                      <span
                        className={`font-semibold block ${
                          u.activo === 1 ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {u.activo === 1 ? 'Activo' : 'Desactivado'}
                      </span>
                      {u.activo === 1 && u.must_change_password === 1 ? (
                        <span className="text-[11px] text-amber-700 font-semibold block">
                          Clave temporal pendiente
                        </span>
                      ) : u.activo === 1 && u.pendiente_activacion === 1 ? (
                        <span className="text-[11px] text-amber-700 font-medium block">
                          Pendiente de activar
                        </span>
                      ) : (
                        u.activo === 1 &&
                        u.password_actualizada_en && (
                          <span className="text-[10px] text-slate-400 block">
                            Clave act.: {u.password_actualizada_en.slice(0, 10)}
                          </span>
                        )
                      )}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => openEdit(u)}
                        title="Editar usuario o asignar contraseña"
                        className="p-1.5 text-slate-500 hover:text-blue-800 hover:bg-blue-50 rounded-md cursor-pointer"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md max-h-[92vh] overflow-y-auto shadow-xl">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                {editing ? 'Editar usuario' : 'Crear nuevo usuario'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSave} className="p-4 sm:p-6 space-y-4">
              {formError && (
                <div className="px-4 py-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
                  {formError}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Nombre completo</label>
                <input
                  type="text"
                  required
                  minLength={3}
                  value={nombreCompleto}
                  onChange={(e) => setNombreCompleto(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              {!editing && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Nombre de usuario</label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Correo electrónico</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Cédula</label>
                  <input
                    type="text"
                    value={cedula}
                    onChange={(e) => setCedula(e.target.value)}
                    placeholder="0912345678"
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Unidad</label>
                  <input
                    type="text"
                    value={unidad}
                    onChange={(e) => setUnidad(e.target.value)}
                    placeholder="AUDITORIA EXTERNA"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Cargo</label>
                  <input
                    type="text"
                    value={cargo}
                    onChange={(e) => setCargo(e.target.value)}
                    placeholder="Especialista..."
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Rol</label>
                  <select
                    value={rol}
                    onChange={(e) => setRol(e.target.value as UserRole)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="EMPLEADO">Empleado / Servidor</option>
                    <option value="ADMIN">Administrador</option>
                  </select>
                </div>

                {editing && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Estado</label>
                    <select
                      value={activo ? '1' : '0'}
                      onChange={(e) => setActivo(e.target.value === '1')}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="1">Activo</option>
                      <option value="0">Desactivado</option>
                    </select>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {editing ? 'Nueva contraseña (dejar vacío para conservar)' : 'Contraseña inicial (mín. 6 caracteres)'}
                </label>
                <input
                  type="password"
                  required={!editing}
                  minLength={editing && !password ? undefined : 6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
                {(!editing || password.length > 0) && (
                  <label className="mt-2.5 flex items-start gap-2 text-xs text-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={claveTemporal}
                      onChange={(e) => setClaveTemporal(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-blue-900 focus:ring-blue-700"
                    />
                    <span>
                      Asignar como <strong>clave temporal</strong> (obligará al usuario a cambiarla en su primer ingreso)
                    </span>
                  </label>
                )}
              </div>

              <div className="pt-4 border-t border-slate-200 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-sm font-semibold text-white bg-slate-900 hover:bg-blue-900 rounded-lg disabled:opacity-60 cursor-pointer"
                >
                  {saving ? 'Guardando...' : 'Guardar usuario'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
