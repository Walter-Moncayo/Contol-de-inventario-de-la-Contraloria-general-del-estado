import { useEffect, useState, type FormEvent } from 'react';
import { Building2, Plus, Pencil, Trash2, X, Search, History, ShoppingBag } from 'lucide-react';
import { apiRequest, formatCurrency } from '../lib/api';
import type { Proveedor, ProveedorComprasResponse, UserRole } from '../types';

interface ProveedoresViewProps {
  userRole: UserRole;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

export function ProveedoresView({ userRole, onNotify }: ProveedoresViewProps) {
  const isAdmin = userRole === 'ADMIN';
  const [proveedores, setProveedores] = useState<Proveedor[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Proveedor | null>(null);
  const [razonSocial, setRazonSocial] = useState('');
  const [ruc, setRuc] = useState('');
  const [telefono, setTelefono] = useState('');
  const [correo, setCorreo] = useState('');
  const [direccion, setDireccion] = useState('');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Proveedor | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Purchase history drawer/modal
  const [historyProv, setHistoryProv] = useState<Proveedor | null>(null);
  const [historyData, setHistoryData] = useState<ProveedorComprasResponse | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);

  async function loadProveedores() {
    setLoading(true);
    try {
      const data = await apiRequest<Proveedor[]>('/api/proveedores');
      setProveedores(data);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Error al cargar proveedores.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadProveedores();
  }, []);

  function openCreate() {
    setEditing(null);
    setRazonSocial('');
    setRuc('');
    setTelefono('');
    setCorreo('');
    setDireccion('');
    setFormError('');
    setModalOpen(true);
  }

  function openEdit(prov: Proveedor) {
    setEditing(prov);
    setRazonSocial(prov.razon_social);
    setRuc(prov.ruc);
    setTelefono(prov.telefono);
    setCorreo(prov.correo);
    setDireccion(prov.direccion);
    setFormError('');
    setModalOpen(true);
  }

  async function openHistory(prov: Proveedor) {
    setHistoryProv(prov);
    setHistoryData(null);
    setLoadingHistory(true);
    try {
      const res = await apiRequest<ProveedorComprasResponse>(`/api/proveedores/${prov.id}/compras`);
      setHistoryData(res);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Error al cargar historial de compras.');
    } finally {
      setLoadingHistory(false);
    }
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setFormError('');
    setSaving(true);
    try {
      const payload = {
        razon_social: razonSocial.trim(),
        ruc: ruc.trim(),
        telefono: telefono.trim(),
        correo: correo.trim(),
        direccion: direccion.trim(),
      };
      if (editing) {
        await apiRequest(`/api/proveedores/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onNotify('success', 'Información del proveedor actualizada.');
      } else {
        await apiRequest('/api/proveedores', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onNotify('success', 'Proveedor registrado correctamente.');
      }
      setModalOpen(false);
      await loadProveedores();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'No se pudo guardar el proveedor.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await apiRequest(`/api/proveedores/${deleteTarget.id}`, { method: 'DELETE' });
      onNotify('success', `Proveedor "${deleteTarget.razon_social}" eliminado.`);
      setDeleteTarget(null);
      await loadProveedores();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo eliminar el proveedor.');
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  const filtered = proveedores.filter((p) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      p.razon_social.toLowerCase().includes(q) ||
      p.ruc.includes(q) ||
      p.correo.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-5">
      <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 shadow-xs">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar empresa, RUC o correo electrónico..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
          />
        </div>

        {isAdmin && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#0B1426] hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl transition-colors whitespace-nowrap cursor-pointer shadow-xs"
          >
            <Plus className="w-4 h-4" />
            <span>Nuevo proveedor</span>
          </button>
        )}
      </div>

      <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
        {loading ? (
          <div className="p-8 space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-12 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center">
            <Building2 className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="mt-3 text-sm font-semibold text-slate-800">Sin proveedores registrados</p>
            <p className="mt-1 text-xs text-slate-500">Agrega un proveedor con su RUC y datos de contacto.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                  <th className="py-3.5 px-4">Empresa / Razón social</th>
                  <th className="py-3.5 px-4">RUC</th>
                  <th className="py-3.5 px-4">Teléfono</th>
                  <th className="py-3.5 px-4">Correo electrónico</th>
                  <th className="py-3.5 px-4">Dirección</th>
                  <th className="py-3.5 px-4 text-right">Productos</th>
                  <th className="py-3.5 px-4 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((prov) => (
                  <tr key={prov.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3.5 px-4 font-semibold text-slate-900">{prov.razon_social}</td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                      {prov.ruc}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                      {prov.telefono}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-600">{prov.correo}</td>
                    <td className="py-3.5 px-4 text-xs text-slate-600 max-w-xs truncate">{prov.direccion}</td>
                    <td className="py-3.5 px-4 text-right font-mono text-xs font-semibold text-slate-800 tabular-nums">
                      {prov.total_productos ?? 0}
                    </td>
                    <td className="py-3.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openHistory(prov)}
                          title="Historial de compras"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-lg cursor-pointer"
                        >
                          <History className="w-3.5 h-3.5" />
                          <span>Compras</span>
                        </button>
                        {isAdmin && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEdit(prov)}
                              title="Editar proveedor"
                              className="p-1.5 text-slate-500 hover:text-blue-800 hover:bg-blue-50 rounded-lg cursor-pointer"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(prov)}
                              title="Eliminar proveedor"
                              className="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-lg cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Purchase History Modal */}
      {historyProv && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-3xl max-h-[92vh] overflow-y-auto shadow-xl">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-3 min-w-0">
                <div className="p-2 bg-emerald-50 text-emerald-700 rounded-xl shrink-0">
                  <ShoppingBag className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-base font-bold text-slate-900 truncate">
                    Historial de compras · {historyProv.razon_social}
                  </h3>
                  <p className="text-xs text-slate-500 font-mono">RUC: {historyProv.ruc}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setHistoryProv(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 sm:p-6 space-y-5">
              {loadingHistory ? (
                <div className="space-y-3">
                  <div className="h-20 bg-slate-100 rounded-xl animate-pulse" />
                  <div className="h-40 bg-slate-100 rounded-xl animate-pulse" />
                </div>
              ) : !historyData ? (
                <p className="text-sm text-slate-500 text-center py-8">No se pudo cargar el historial.</p>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl">
                      <p className="text-xs text-slate-500">Órdenes / Ingresos</p>
                      <p className="text-xl font-bold text-slate-900 font-mono mt-1 tabular-nums">
                        {historyData.resumen.total_ordenes}
                      </p>
                    </div>
                    <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl">
                      <p className="text-xs text-slate-500">Unidades recibidas</p>
                      <p className="text-xl font-bold text-slate-900 font-mono mt-1 tabular-nums">
                        {historyData.resumen.total_unidades.toLocaleString('es-EC')}
                      </p>
                    </div>
                    <div className="p-4 bg-emerald-50/70 border border-emerald-200 rounded-xl">
                      <p className="text-xs text-emerald-800">Total invertido</p>
                      <p className="text-xl font-bold text-emerald-700 font-mono mt-1 tabular-nums">
                        {formatCurrency(historyData.resumen.total_invertido)}
                      </p>
                    </div>
                  </div>

                  {historyData.compras.length === 0 ? (
                    <div className="p-10 text-center border border-slate-200 rounded-xl text-sm text-slate-500">
                      Este proveedor aún no registra ingresos de compra en el historial.
                    </div>
                  ) : (
                    <div className="border border-slate-200 rounded-xl overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                            <th className="py-2.5 px-3">Fecha</th>
                            <th className="py-2.5 px-3">Producto</th>
                            <th className="py-2.5 px-3 text-right">Cant.</th>
                            <th className="py-2.5 px-3 text-right">Costo Unit.</th>
                            <th className="py-2.5 px-3 text-right">Subtotal</th>
                            <th className="py-2.5 px-3">Responsable</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {historyData.compras.map((c) => (
                            <tr key={c.id} className="hover:bg-slate-50">
                              <td className="py-2.5 px-3 font-mono text-slate-600 tabular-nums whitespace-nowrap">
                                {c.fecha_entrada}
                              </td>
                              <td className="py-2.5 px-3">
                                <p className="font-semibold text-slate-900">{c.producto_nombre}</p>
                                <p className="text-[11px] text-slate-500 font-mono">
                                  {c.producto_codigo}
                                  {c.observacion ? ` · ${c.observacion}` : ''}
                                </p>
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-900 tabular-nums">
                                +{c.cantidad}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono text-slate-700 tabular-nums">
                                {formatCurrency(c.precio_unitario)}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono font-semibold text-emerald-700 tabular-nums">
                                {formatCurrency(c.total)}
                              </td>
                              <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">{c.responsable}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-lg max-h-[92vh] overflow-y-auto shadow-xl">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                {editing ? 'Editar proveedor' : 'Registrar proveedor'}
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
                <div className="px-4 py-2.5 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700">
                  {formError}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Nombre de empresa / Razón social</label>
                <input
                  type="text"
                  required
                  minLength={3}
                  value={razonSocial}
                  onChange={(e) => setRazonSocial(e.target.value)}
                  placeholder="Comercializadora Andina S.A."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">RUC (10 a 13 dígitos)</label>
                  <input
                    type="text"
                    required
                    pattern="\d{10,13}"
                    maxLength={13}
                    value={ruc}
                    onChange={(e) => setRuc(e.target.value)}
                    placeholder="1260000140001"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Teléfono</label>
                  <input
                    type="text"
                    required
                    value={telefono}
                    onChange={(e) => setTelefono(e.target.value)}
                    placeholder="05 273 0100"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Correo electrónico</label>
                <input
                  type="email"
                  required
                  value={correo}
                  onChange={(e) => setCorreo(e.target.value)}
                  placeholder="ventas@proveedor.com"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Dirección</label>
                <input
                  type="text"
                  required
                  minLength={5}
                  value={direccion}
                  onChange={(e) => setDireccion(e.target.value)}
                  placeholder="Av. Principal 123, Ciudad"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <div className="pt-4 border-t border-slate-200 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#0B1426] hover:bg-emerald-700 rounded-xl disabled:opacity-60 cursor-pointer"
                >
                  {saving ? 'Guardando...' : 'Guardar proveedor'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md p-5 sm:p-6 shadow-xl">
            <h3 className="text-base font-bold text-slate-900">Eliminar proveedor</h3>
            <p className="mt-2 text-sm text-slate-600">
              ¿Confirmas eliminar a <span className="font-semibold text-slate-900">{deleteTarget.razon_social}</span>?
            </p>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl disabled:opacity-60 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleDelete}
                className="px-4 py-2 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-xl disabled:opacity-60 cursor-pointer"
              >
                {deleting ? 'Eliminando...' : 'Eliminar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
