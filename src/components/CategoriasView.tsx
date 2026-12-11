import { useEffect, useState, type FormEvent } from 'react';
import { FolderTree, Plus, Pencil, Trash2, X, Layers, Search, Package } from 'lucide-react';
import { apiRequest, formatCurrency } from '../lib/api';
import type { Categoria, Producto, UserRole } from '../types';

interface CategoriasViewProps {
  userRole: UserRole;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

export function CategoriasView({ userRole, onNotify }: CategoriasViewProps) {
  const isAdmin = userRole === 'ADMIN';
  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [selectedCat, setSelectedCat] = useState<Categoria | null>(null);
  const [catProducts, setCatProducts] = useState<Producto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingProducts, setLoadingProducts] = useState(false);

  const [catSearch, setCatSearch] = useState('');
  const [prodSearch, setProdSearch] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Categoria | null>(null);
  const [nombre, setNombre] = useState('');
  const [descripcion, setDescripcion] = useState('');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Categoria | null>(null);
  const [deleting, setDeleting] = useState(false);

  async function loadCategorias() {
    setLoading(true);
    try {
      const data = await apiRequest<Categoria[]>('/api/categorias');
      setCategorias(data);
      if (data.length > 0 && !selectedCat) {
        selectCategoria(data[0]);
      } else if (selectedCat) {
        const refreshed = data.find((c) => c.id === selectedCat.id) || data[0] || null;
        if (refreshed) selectCategoria(refreshed);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Error al cargar categorías.');
    } finally {
      setLoading(false);
    }
  }

  async function selectCategoria(cat: Categoria) {
    setSelectedCat(cat);
    setLoadingProducts(true);
    try {
      const prods = await apiRequest<Producto[]>(`/api/categorias/${cat.id}/productos`);
      setCatProducts(prods);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudieron consultar los productos.');
    } finally {
      setLoadingProducts(false);
    }
  }

  useEffect(() => {
    loadCategorias();
  }, []);

  function openCreate() {
    setEditing(null);
    setNombre('');
    setDescripcion('');
    setFormError('');
    setModalOpen(true);
  }

  function openEdit(cat: Categoria) {
    setEditing(cat);
    setNombre(cat.nombre);
    setDescripcion(cat.descripcion);
    setFormError('');
    setModalOpen(true);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setFormError('');
    setSaving(true);
    try {
      if (editing) {
        await apiRequest(`/api/categorias/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify({ nombre, descripcion }),
        });
        onNotify('success', 'Categoría actualizada.');
      } else {
        await apiRequest('/api/categorias', {
          method: 'POST',
          body: JSON.stringify({ nombre, descripcion }),
        });
        onNotify('success', 'Categoría creada.');
      }
      setModalOpen(false);
      await loadCategorias();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Error al guardar categoría.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await apiRequest(`/api/categorias/${deleteTarget.id}`, { method: 'DELETE' });
      onNotify('success', `Categoría "${deleteTarget.nombre}" eliminada.`);
      if (selectedCat?.id === deleteTarget.id) {
        setSelectedCat(null);
        setCatProducts([]);
      }
      setDeleteTarget(null);
      await loadCategorias();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo eliminar la categoría.');
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  const filteredCats = categorias.filter((c) => {
    const q = catSearch.trim().toLowerCase();
    if (!q) return true;
    return c.nombre.toLowerCase().includes(q) || (c.descripcion || '').toLowerCase().includes(q);
  });

  const filteredProds = catProducts.filter((p) => {
    const q = prodSearch.trim().toLowerCase();
    if (!q) return true;
    return p.nombre.toLowerCase().includes(q) || p.codigo.toLowerCase().includes(q);
  });

  return (
    <div className="space-y-6">
      {/* Header Toolbar */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={catSearch}
            onChange={(e) => setCatSearch(e.target.value)}
            placeholder="Filtrar categorías..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
          />
        </div>

        {isAdmin && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#0B1426] hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap shadow-xs"
          >
            <Plus className="w-4 h-4" />
            <span>Nueva categoría</span>
          </button>
        )}
      </div>

      {/* Category Cards Grid */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="h-36 bg-white border border-slate-200 rounded-2xl animate-pulse" />
          ))}
        </div>
      ) : filteredCats.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center text-sm text-slate-500">
          No hay categorías que coincidan con el filtro aplicado.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredCats.map((cat) => {
            const active = selectedCat?.id === cat.id;
            return (
              <div
                key={cat.id}
                className={`bg-white rounded-2xl p-5 border transition-all shadow-xs flex flex-col justify-between gap-4 ${
                  active
                    ? 'border-emerald-600 ring-2 ring-emerald-500/15'
                    : 'border-slate-200/90 hover:border-slate-300'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => selectCategoria(cat)}
                    className="flex items-start gap-3 text-left flex-1 min-w-0 cursor-pointer"
                  >
                    <div
                      className={`p-2.5 rounded-xl shrink-0 ${
                        active ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      <Layers className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-sm font-bold text-slate-900 truncate">{cat.nombre}</h3>
                      <p className="text-xs text-slate-500 mt-1 line-clamp-2">
                        {cat.descripcion || 'Sin descripción registrada'}
                      </p>
                    </div>
                  </button>

                  {isAdmin && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEdit(cat)}
                        title="Editar categoría"
                        className="p-1.5 text-slate-400 hover:text-blue-800 hover:bg-blue-50 rounded-lg cursor-pointer"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(cat)}
                        title="Eliminar categoría"
                        className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-lg cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>

                <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs">
                  <div className="flex items-center gap-4 tabular-nums">
                    <span className="text-slate-600">
                      <strong className="text-slate-900">{cat.total_productos ?? 0}</strong> productos
                    </span>
                    <span className="text-slate-600">
                      <strong className="text-slate-900">{cat.total_unidades ?? 0}</strong> unidades
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => selectCategoria(cat)}
                    className={`text-xs font-semibold cursor-pointer ${
                      active ? 'text-emerald-700' : 'text-blue-800 hover:underline'
                    }`}
                  >
                    {active ? 'Seleccionada' : 'Ver productos'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Selected Category Products Table */}
      <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
        <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              {selectedCat ? `Productos en ${selectedCat.nombre}` : 'Productos por categoría'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {selectedCat ? selectedCat.descripcion || 'Detalle de existencias de esta categoría' : 'Elige una tarjeta'}
            </p>
          </div>
          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 w-full sm:w-auto">
            <div className="relative w-full sm:w-auto">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={prodSearch}
                onChange={(e) => setProdSearch(e.target.value)}
                placeholder="Buscar en categoría..."
                className="w-full sm:w-auto pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>
            <span className="text-xs font-mono text-slate-600 tabular-nums whitespace-nowrap">
              {filteredProds.length} registros
            </span>
          </div>
        </div>

        {loadingProducts ? (
          <div className="p-6 space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-10 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : !selectedCat ? (
          <div className="p-12 text-center">
            <FolderTree className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="mt-3 text-sm text-slate-500">Selecciona una tarjeta de categoría para ver sus productos.</p>
          </div>
        ) : filteredProds.length === 0 ? (
          <div className="p-12 text-center">
            <Package className="w-9 h-9 text-slate-300 mx-auto" />
            <p className="mt-2 text-sm text-slate-500">No hay productos para mostrar en esta categoría.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                  <th className="py-3 px-4">Código</th>
                  <th className="py-3 px-4">Producto</th>
                  <th className="py-3 px-4">Proveedor</th>
                  <th className="py-3 px-4 text-right">P. Unitario</th>
                  <th className="py-3 px-4 text-right">Stock actual</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredProds.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                      {p.codigo}
                    </td>
                    <td className="py-3 px-4 font-medium text-slate-900">{p.nombre}</td>
                    <td className="py-3 px-4 text-xs text-slate-600">{p.proveedor_nombre}</td>
                    <td className="py-3 px-4 text-right font-mono text-xs text-slate-900 tabular-nums">
                      {formatCurrency(p.precio)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs font-bold tabular-nums">
                      <span
                        className={
                          p.stock_actual === 0
                            ? 'text-red-700'
                            : p.stock_actual <= p.stock_minimo
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                        }
                      >
                        {p.stock_actual}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create / Edit Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md max-h-[92vh] overflow-y-auto shadow-xl">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                {editing ? 'Editar categoría' : 'Nueva categoría'}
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
                <label className="block text-xs font-medium text-slate-700 mb-1">Nombre de categoría</label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={nombre}
                  onChange={(e) => setNombre(e.target.value)}
                  placeholder="Ej. Materiales de Oficina"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Descripción</label>
                <textarea
                  rows={3}
                  value={descripcion}
                  onChange={(e) => setDescripcion(e.target.value)}
                  placeholder="Describe qué tipo de productos agrupa"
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
                  {saving ? 'Guardando...' : 'Guardar categoría'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md p-5 sm:p-6 shadow-xl">
            <h3 className="text-base font-bold text-slate-900">Eliminar categoría</h3>
            <p className="mt-2 text-sm text-slate-600">
              ¿Deseas eliminar la categoría <span className="font-semibold text-slate-900">{deleteTarget.nombre}</span>?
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
